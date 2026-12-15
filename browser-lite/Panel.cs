using System;
using System.IO;
using System.IO.Pipes;
using System.Collections.Generic;
using System.Diagnostics;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Microsoft.Win32.SafeHandles;

class Panel {
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent,IntPtr child);
 delegate bool EachWindow(IntPtr w,IntPtr l);
 [DllImport("user32.dll")] static extern bool EnumWindows(EachWindow cb,IntPtr arg);
 [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr w,int flag);
 [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("kernel32.dll")] static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out int pid);
 static JavaScriptSerializer json=new JavaScriptSerializer();
 static string channel="BrowserLite_olalfhbh";
 static int hostPid,chromePid;
 static string session,documentId,caption;
 static IntPtr hwnd;
 static AutomationElement document;
 static int Parent(int id){
  using(var q=new ManagementObjectSearcher("SELECT ParentProcessId FROM Win32_Process WHERE ProcessId="+id))
  using(var result=q.Get())foreach(ManagementObject row in result)return Convert.ToInt32(row["ParentProcessId"]);
  return 0;
 }
 static int Chrome(int host){
  if(Process.GetProcessById(host).ProcessName!="BrowserLite")throw new Exception("Invalid bridge");
  int pid=Parent(host);
  if(Process.GetProcessById(pid).ProcessName=="cmd")pid=Parent(pid);
  if(Process.GetProcessById(pid).ProcessName!="chrome")throw new Exception("Chrome unavailable");
  return pid;
 }
 static void Check(){
  using(var pipe=new NamedPipeClientStream(".",channel,PipeDirection.InOut)){
   pipe.Connect(900);
   int pid;
   if(!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid)||hostPid!=0&&hostPid!=pid)throw new Exception("Bridge changed");
   var query=new Dictionary<string,string>{{"steps","bg panel-session"}};
   if(caption!=null)query.Add("caption",caption);
   var data=Encoding.UTF8.GetBytes(json.Serialize(query));
   pipe.Write(BitConverter.GetBytes(data.Length),0,4);pipe.Write(data,0,data.Length);pipe.Flush();
   using(var reader=new BinaryReader(pipe)){
    int n=reader.ReadInt32();
    if(n<=0||n>4096)throw new Exception("Invalid status");
    var status=json.Deserialize<Dictionary<string,string>>(Encoding.UTF8.GetString(reader.ReadBytes(n)));
    if(status.ContainsKey("error"))throw new Exception(status["error"]);
    Guid g;
    if(!status.ContainsKey("text")||!Guid.TryParse(status["text"],out g))throw new Exception("Update Browser Lite in Chrome");
    if(session!=null&&session!=status["text"])throw new Exception("Session changed");
    session=status["text"];hostPid=pid;
   }
  }
 }
 static int Pid(IntPtr w){int pid;GetWindowThreadProcessId(w,out pid);return pid;}
 static string Key(AutomationElement e){return String.Join(".",e.GetRuntimeId());}
 static string Clean(string s){
  s=Regex.Replace(s??"",@"\s+"," ").Trim();
  return s.Length<=105?s:s.Substring(0,104)+"…";
 }
 static bool Find(){
  var windows=new List<IntPtr>();
  EnumWindows((w,l)=>{
   if(Pid(w)==chromePid&&IsWindowVisible(w)&&GetWindow(w,4)!=IntPtr.Zero)windows.Add(w);
   return true;
  },IntPtr.Zero);
  int count=0;
  foreach(var w in windows){
   try{if(Inspect(w))count++;}
   catch(ElementNotAvailableException){}
  }
  if(count>1)throw new Exception("Multiple extension panels. Keep one open.");
  return count==1;
 }
 static bool Inspect(IntPtr w){
  var hwnd=w;
  if(hwnd==IntPtr.Zero||Pid(hwnd)!=chromePid||!IsWindowVisible(hwnd))return false;
  var owner=GetWindow(hwnd,4);
  if(owner==IntPtr.Zero||Pid(owner)!=chromePid)return false;
  var root=AutomationElement.FromHandle(hwnd);
  if(root.Current.ClassName!="Chrome_WidgetWin_1")return false;
  var panel=root.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.ClassNameProperty,"ExtensionPopup"));
  if(panel==null)return false;
  var doc=panel.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Document));
  object p;
  if(doc==null||!doc.TryGetCurrentPattern(ValuePattern.Pattern,out p))return false;
  Uri uri;
  if(!Uri.TryCreate(((ValuePattern)p).Current.Value,UriKind.Absolute,out uri)||uri.Scheme!="chrome-extension"||!Regex.IsMatch(uri.Host,"^[a-p]{32}$"))return false;
  caption=AutomationElement.FromHandle(owner).Current.Name;
  Panel.hwnd=w;document=doc;documentId=session+"|"+hwnd+"|"+Key(doc)+"|"+uri.Host;
  return true;
 }
 static void Guard(){
  Check();
  if(!IsWindowVisible(hwnd)||Pid(hwnd)!=chromePid||!documentId.Contains("|"+Key(document)+"|"))throw new Exception("Panel closed or changed");
 }
 static string Role(AutomationElement e){
  var t=e.Current.ControlType;
  if(t==ControlType.Button)return "button";
  if(t==ControlType.CheckBox)return "check";
  if(t==ControlType.Edit)return "field";
  if(t==ControlType.RadioButton)return "radio";
  if(t==ControlType.TabItem)return "tab";
  if(t==ControlType.MenuItem)return "menu";
  if(t==ControlType.ListItem)return "item";
  if(t==ControlType.Hyperlink)return "link";
  if(t==ControlType.Text)return "text";
  return "";
 }
 static bool Safe(AutomationElement e){
  var c=e.Current;
  if(c.IsOffscreen||c.IsPassword||c.ControlType==ControlType.Document)return false;
  var a=TreeWalker.ControlViewWalker.GetParent(e);
  for(int n=0;a!=null&&n<35;n++){
   if(a.Current.ControlType==ControlType.Document)return Key(a)==Key(document);
   if(a.Current.IsPassword||a.Current.ControlType==ControlType.Edit)return false;
   a=TreeWalker.ControlViewWalker.GetParent(a);
  }
  return false;
 }
 static string Signature(AutomationElement e){return documentId+"|"+Key(e)+"|"+Role(e)+"|"+Clean(e.Current.Name);}
 static void Apply(AutomationElement e,string op,string value){
  if(!Safe(e)||!e.Current.IsEnabled)throw new Exception("Unavailable control");
  // Chrome UIA actions can activate the render host when the popup is in the background.
  IntPtr active=GetForegroundWindow();
  if(active!=hwnd&&!IsChild(hwnd,active))throw new Exception("Panel inactive. Read only until focused.");
  object p;
  if(op=="fill"&&Role(e)=="field"&&e.TryGetCurrentPattern(ValuePattern.Pattern,out p)){
   if(((ValuePattern)p).Current.IsReadOnly)throw new Exception("Read only");
   ((ValuePattern)p).SetValue(value);
  }else if(op=="click"&&Role(e)!="text"&&Role(e)!="field"){
   if(e.TryGetCurrentPattern(TogglePattern.Pattern,out p))((TogglePattern)p).Toggle();
   else if(e.TryGetCurrentPattern(InvokePattern.Pattern,out p))((InvokePattern)p).Invoke();
   else if(e.TryGetCurrentPattern(SelectionItemPattern.Pattern,out p))((SelectionItemPattern)p).Select();
   else throw new Exception("Control has no accessible action");
  }else throw new Exception("Unsupported panel action");
 }
 public class Request{
  public string pipe{get;set;}
  public int wait{get;set;}public int limit{get;set;}public int offset{get;set;}
  public string[] lines{get;set;}public Dictionary<string,string> refs{get;set;}
 }
 static object Run(Request r){
  if(r.pipe!=null){
   if(!Regex.IsMatch(r.pipe,@"\ABrowserLite_olalfhbh_[0-9a-f]{32}\z"))throw new Exception("Invalid channel");
   channel=r.pipe;
  }
  Check();chromePid=Chrome(hostPid);
  var clock=Stopwatch.StartNew();
  while(!Find()){
   if(clock.ElapsedMilliseconds>=r.wait*1000)throw new Exception("No open Chrome extension panel");
   Thread.Sleep(180);
  }
  Guard();
  bool changed=false;
  foreach(var line in r.lines){
   var parts=line.Split(new[]{' '},3);
   var op=parts[0];
   if(op=="quiet")return new {text="ok"};
   int remaining=changed?2:0;
   Observe:
   Guard();
   var items=document.FindAll(TreeScope.Descendants,Condition.TrueCondition);
   if(op=="view"||op=="read"){
    string filter=line.Substring(op.Length).Trim();
    var result=new List<object>();
    var text=new StringBuilder();
    int skip=r.offset;
    foreach(AutomationElement e in items){
     var role=Role(e);
     if(role==""||op=="view"&&role=="text"||e.Current.IsPassword)continue;
     string label=Clean(e.Current.Name);
     if(label.IndexOf(filter,StringComparison.OrdinalIgnoreCase)<0||!Safe(e))continue;
     if(op=="read"){
      if(label.Length>0)text.AppendLine(label);
      if((long)text.Length>(long)r.offset+r.limit)break;
     }else{
      if(skip-->0)continue;
      if(result.Count>=r.limit)break;
      object pattern;
      if(e.TryGetCurrentPattern(TogglePattern.Pattern,out pattern))label+=" "+((TogglePattern)pattern).Current.ToggleState;
      result.Add(new {key=Signature(e),label=role+" "+label+(e.Current.IsEnabled?"":" disabled")});
     }
    }
    Guard();
    if(remaining>0 && text.Length==0 && result.Count==0){
     remaining--;
     Thread.Sleep(180);
     goto Observe;
    }
    if(op=="read"){
     var s=text.ToString().Trim();
     return new {panel=documentId,text=r.offset>=s.Length?"(empty)":s.Substring(r.offset,Math.Min(r.limit,s.Length-r.offset))};
    }
    return new {panel=documentId,title=Clean(document.Current.Name),extension=documentId.Split('|')[3],controls=result};
   }
   string expected;
   if(parts.Length<2||!r.refs.TryGetValue(parts[1],out expected))throw new Exception("Refresh panel view");
   AutomationElement target=null;
   foreach(AutomationElement e in items){
    if(!e.Current.IsPassword&&Role(e)!=""&&Signature(e)==expected){target=e;break;}
   }
   if(target==null)throw new Exception("Panel changed. Refresh view");
   Guard();
   Apply(target,op,parts.Length>2?parts[2]:"");
   changed=true;
   Thread.Sleep(100);
  }
  return new {text="ok"};
 }
 [MTAThread]
 static void Main(){
  Console.InputEncoding=new UTF8Encoding(false);Console.OutputEncoding=new UTF8Encoding(false);
  try{Console.WriteLine(json.Serialize(Run(json.Deserialize<Request>(Console.ReadLine()))));}
  catch(Exception e){Console.WriteLine(json.Serialize(new {error=Clean(e.Message)}));}
 }
}
