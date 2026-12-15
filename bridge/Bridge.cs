using System;
using System.IO;
using System.IO.Pipes;
using System.Threading;
using System.Security.AccessControl;
using System.Security.Principal;

class Bridge {
 static Stream input=Console.OpenStandardInput(), output=Console.OpenStandardOutput();
 static AutoResetEvent ready=new AutoResetEvent(false);
 static byte[] reply;
 static byte[] Read(Stream s,int n){
   var b=new byte[n];
   for(int i=0;i<n;){
     int k=s.Read(b,i,n-i);
     if(k==0) throw new EndOfStreamException();
     i+=k;
   }
   return b;
 }
 static byte[] Frame(Stream s){
   int n=BitConverter.ToInt32(Read(s,4),0);
   if(n<1||n>65536)throw new InvalidDataException();
   return Read(s,n);
 }
 static void Send(Stream s,byte[] b){
   s.Write(BitConverter.GetBytes(b.Length),0,4);
   s.Write(b,0,b.Length);
   s.Flush();
 }
 static void Receive(){
   try{while(true){reply=Frame(input);ready.Set();}}
   catch{Environment.Exit(0);}
 }
 static void Main(string[] args){
   bool chromium=args.Length>0&&args[0]=="chrome-extension://olalfhbhlbpenegikcdpdhgfmeicodid/";
   bool firefox=args.Length==2&&args[1]=="browser-lite@local.browser-lite"&&
     Path.IsPathRooted(args[0])&&Path.GetFileName(args[0])=="firefox.json";
   if(!chromium&&!firefox)return;
   string channel="BrowserLite_olalfhbh_"+Guid.NewGuid().ToString("N");
   var acl=new PipeSecurity();
   acl.SetAccessRuleProtection(true,false);
   acl.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,PipeAccessRights.FullControl,AccessControlType.Allow));
   new Thread(Receive){IsBackground=true}.Start();
   try{
    using(var pipe=new NamedPipeServerStream(channel,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.None,65536,65536,acl)){
     for(;;){
      pipe.WaitForConnection();
      using(var timer=new Timer(x=>Environment.Exit(2),null,15000,Timeout.Infinite)){
       try{Send(output,Frame(pipe));if(!ready.WaitOne(12000))return;Send(pipe,reply);pipe.WaitForPipeDrain();}
       catch(IOException){}
       finally{pipe.Disconnect();}
      }
     }
    }
   }catch{Environment.Exit(1);}
 }
}
