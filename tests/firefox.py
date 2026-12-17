"""Temporary Firefox add-on and native host, invoked by windows.ps1 -Firefox."""
import base64, http.server, json, pathlib, struct, subprocess, sys, threading, time
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

nonce, directory, binary = sys.argv[1:]
root = pathlib.Path(directory)
assert root.name == 'bl-' + nonce
assert nonce in (root / 'browser-lite/connections.cjs').read_text(encoding='utf8')
assert nonce in (root / 'Firefox/worker.js').read_text(encoding='utf8')

scenarios = pathlib.Path(__file__).with_name('scenarios.cjs')
figures = scenarios.parent / 'figures'
pages = json.loads(subprocess.check_output(['node','-e',
    'console.log(JSON.stringify(require(process.argv[1]).pages))',str(scenarios)]))

class Fixture(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass
    def do_GET(self):
        if self.path in ('/scan.pdf','/catalog.svg','/book.svg'):
            self.send_response(200)
            self.send_header('Content-Type','application/pdf' if self.path.endswith('.pdf') else 'image/svg+xml')
            self.end_headers()
            self.wfile.write((figures/self.path[1:]).read_bytes())
            return
        self.send_response(200)
        if self.path=='/fixture.csv':
            self.send_header('Content-Type','text/csv')
            self.send_header('Content-Disposition','attachment; filename="fixture.csv"')
            self.end_headers()
            self.wfile.write(b'id,value\n1,ok\n')
            return
        self.send_header('Content-Type','text/html; charset=utf-8')
        self.end_headers()
        if self.path in pages:
            self.wfile.write(pages[self.path].encode('utf8'))
        elif self.path=='/child':
            self.wfile.write(b'<body>Embedded</body>')
        else:
            self.wfile.write(b'<!doctype html><title>Report</title><p>Fixture</p><input placeholder="City">'
                b'<table><tr><th>SKU</th></tr><tr><td>A</td></tr><tr><td>B</td></tr></table>'
                b'<a href="/fixture.csv" download="fixture.csv">Sample</a>'
                b'<iframe src="/child"></iframe>')
            self.wfile.write((figures/'sources.html').read_bytes())

server = http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
options = webdriver.FirefoxOptions()
options.binary_location = binary
options.enable_bidi = True
downloads = root / 'downloads'
downloads.mkdir()
options.set_preference('browser.download.folderList', 2)
options.set_preference('browser.download.dir', str(downloads))
options.set_preference('browser.download.useDownloadDir', True)
options.set_preference('network.proxy.no_proxies_on', 'localhost, 127.0.0.1')
options.set_preference('network.proxy.allow_hijacking_localhost', False)
options.add_argument('-headless')
plugin = subprocess.Popen(['node',root/'browser-lite/server.cjs'],stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,text=True,encoding='utf8')
def run(steps, error=False, offset=0, image=False):
    args = {'steps':steps,'offset':offset}
    plugin.stdin.write(json.dumps({'id':1,'method':'tools/call','params':{'name':'browser','arguments':args}})+'\n')
    plugin.stdin.flush()
    result = json.loads(plugin.stdout.readline())['result']
    value = result['content'][0]['text']
    assert bool(result.get('isError')) == error,(steps,value)
    if image:
        _,image=result['content']
        assert image['type']=='image' and image['mimeType']=='image/png'
        return base64.b64decode(image['data'], validate=True)
    return value

def check_visual(driver,call):
    rows=json.loads(call('extract figures'))
    assert rows['partial']
    items=rows['figures']
    assert [r.get('kind','img') for r in items]==['canvas','canvas','svg','background','pdf','img'],items
    def command(i,suffix=''):
        return 'extract figure '+items[i]['id']+suffix
    scroll=driver.execute_script('return scrollY')
    for i,params,w,h in [(0,'',32,24),(1,' crop=1,2,12,10',12,10),(2,'',100,50),
                         (3,'',860,292),(4,' page=1',860,292),(4,' page=2',860,364),
                         (4,' page=2 crop=243,218,460,82',460,82)]:
        data=call(command(i,params),image=True)
        assert struct.unpack('>II',data[16:24])==(w,h)
        if i<4:
            color=driver.execute_async_script("""
              const [src,done]=arguments, img=new Image()
              img.onload=()=>{
                const ctx=document.createElement('canvas').getContext('2d')
                ctx.drawImage(img,0,0)
                done(Array.from(ctx.getImageData(5,5,1,1).data))
              }
              img.src='data:image/png;base64,'+src
            """,base64.b64encode(data).decode())
            assert color==[[255,0,0,255],[0,0,255,255],[0,128,0,255],[237,243,238,255]][i],color
    for i,suffix,reason in [(4,'','page=N'),(4,' page=3','page out of range'),(4,' page=1 crop=800,0,100,100','Invalid crop'),
                            (0,' page=1','requires a PDF'),(5,'','not_loaded')]:
        assert reason in call(command(i,suffix),error=True)
    driver.execute_script('return window.loadDeferred()')
    assert 'stale' in call(command(5),error=True)
    items=json.loads(call('extract figures'))['figures']
    assert items[5]['status']=='ready'
    assert struct.unpack('>II',call(command(5),image=True)[16:24])==(860,364)
    assert driver.execute_script('return scrollY')==scroll
    print('Firefox canvas, SVG, background, PDF, lazy loading OK')

def wait_for_connection(old=None):
    for _ in range(60):
        items=json.loads(run('bg connections'))
        if len(items)==1 and items[0].get('browser')=='Firefox' and items[0]['id']!=old:
            if items[0]['version'].startswith('153.'):
                assert items[0]['verification']=='Базовые команды проверены'
            return items[0]['id']
        time.sleep(.2)
    raise RuntimeError('No Firefox connection')

def check_scenarios(driver,target):
    prefix='bg '+target+' '
    site='http://127.0.0.1:'+str(server.server_port)
    tabs={}
    handles={}
    for path in pages:
        driver.switch_to.new_window('tab')
        handles[path]=driver.current_window_handle
        driver.get(site+path)
        tabs[path]=run(prefix+'tabs '+driver.title).split()[0]
        assert tabs[path].isdigit()
    def read(key,step,**kwargs):
        return run(prefix+tabs[key]+'\n'+step,**kwargs)
    assert run(prefix+'tabs 3007').startswith(tabs['/cart']+' ')
    assert json.loads(read('/cart','activate focus'))['tab']['focused']
    for path,query,count,words in [('/choice','Тариф',2,['Москва','Пермь','200 ₽','300 ₽']),
            ('/policy','Возврат',1,['Сохраните чек','14 дней','Исключение'])]:
        result=json.loads(read(path,'search '+query))
        assert result['total']==count and result['source']==site+path and not result.get('partial') and result.get('nextOffset') is None
        assert all(w in str(result['results']) for w in words)
    assert '8 шт.' in read('/cart','r') and read('/cart','d')=='='
    assert '8 шт.' in read('/cart','r Кабель')
    driver.switch_to.window(handles['/cart'])
    driver.execute_script("document.querySelector('#a').textContent='Кабель 0 шт.'")
    assert read('/cart','d Кабель')=='Кабель 0 шт.'
    assert 'Чехол' in read('/cart','r')
    driver.execute_script("document.querySelector('#b').remove()")
    assert read('/cart','d')=='Кабель 0 шт.'
    rows=[]
    offset=0
    while offset is not None:
        data=json.loads(read('/table','extract table 1 rows=20',offset=offset))
        assert data['source']==site+'/table'
        rows.extend(data['rows'])
        offset=data['nextOffset']
    assert rows==[['R'+str(i),str(i)] for i in range(23)]
    keys=['/rub','/eur','/missing']
    values=json.loads(run(prefix+'compare '+' '.join(tabs[k] for k in keys)+' -- Цена'))['rows']
    assert [r['value'] for r in values]==['120 ₽','2 €',None]
    assert [r['source'] for r in values]==[site+k for k in keys]
    assert values[-1]['status']=='missing'
    for i,steps in enumerate([prefix+tabs['/cart']+'\nwait text 4000 Never','bg stop']):
        plugin.stdin.write(json.dumps({'id':i,'method':'tools/call',
            'params':{'name':'browser','arguments':{'steps':steps}}})+'\n')
        plugin.stdin.flush()
        time.sleep(.14)
    replies=[json.loads(plugin.stdout.readline()) for _ in range(2)]
    results={r['id']:r['result'] for r in replies}
    assert results[1]['content'][0]['text']=='OFF' and results[0]['isError']
    assert 'OFF' in read('/choice','activate',error=True)
    print('Firefox BL-19 scenarios OK')

try:
    with webdriver.Firefox(options=options) as driver:
        print('Firefox',driver.capabilities['browserVersion'])
        install=lambda:driver.install_web_extension(str(root/'Firefox'),permanent=False)
        driver.get('http://127.0.0.1:'+str(server.server_port)+'/main')
        main=driver.current_window_handle
        # The fixture opens the normal options page via the extension's own API.
        with (root/'Firefox/worker.js').open('a',encoding='utf8') as file:
            file.write('\ninitialized.then(()=>webext.runtime.openOptionsPage())\n')
        addon=install()
        target=wait_for_connection()
        driver.switch_to.window(main)
        WebDriverWait(driver,5).until(lambda d:d.title=='Report')
        tab=run('bg tabs Report').split()[0]
        assert tab.isdigit(),tab
        call=lambda step,**kw:run('bg '+target+' '+tab+'\n'+step,**kw)
        check_visual(driver,call)
        assert 'Fixture' in call('r')
        assert json.loads(call('search Fixture'))['total']==1
        assert json.loads(call('activate focus'))['tab']['focused']
        frames=json.loads(call('frames'))['frames']
        child=next(f for f in frames if f['id']!=0)
        assert 'Embedded' in call('frame '+str(child['id'])+'\nr')
        first=json.loads(call('extract table 1 rows=1'))
        assert first['rows']==[['A']]
        assert json.loads(call('extract table 1 rows=1',offset=first['nextOffset']))['rows']==[['B']]
        link=call('v Sample').split()[0]
        result=call('dl '+link)
        assert result.startswith('Saved '),result.split()[0]
        assert (downloads/'fixture.csv').read_bytes()==b'id,value\n1,ok\n'
        assert json.loads(run('bg files'))['files'][0]['state']=='saved'
        print('Firefox download verified on disk')
        control=call('v City').split()[0]
        call('f '+control+' Test')
        assert driver.find_element(By.CSS_SELECTOR,'input').get_property('value')=='Test'
        WebDriverWait(driver,5).until(lambda d:len(d.window_handles)>1)
        driver.switch_to.window(next(h for h in driver.window_handles if h!=main))
        box=WebDriverWait(driver,5).until(lambda d:d.find_elements(By.CSS_SELECTOR,'#tabs input'))[0]
        if not box.is_selected():
            box.click()
        driver.find_element(By.ID,'apply').click()
        WebDriverWait(driver,5).until(lambda d:d.find_element(By.ID,'message').is_displayed())
        wait_for_connection()
        assert json.loads(run('bg scope'))['mode']=='read'
        assert 'Read-only' in call('activate',error=True)
        driver.close()
        driver.switch_to.window(main)
        driver.uninstall_web_extension(addon)
        install()
        target=wait_for_connection(target)
        assert 'Refresh view' in call('f '+control+' Retry',error=True)
        assert json.loads(run('bg '+target+' scope'))['mode']=='normal'
        check_scenarios(driver,target)
        print('Temporary add-on, search, focus, frames, pagination, form, reconnect and stop OK')
finally:
    plugin.stdin.close()
    plugin.wait(timeout=10)
    server.shutdown()
