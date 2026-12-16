using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using BerryTemperature;
public static class Checks {
  static int checks;
  static void Yes(bool value,string name){if(!value)throw new Exception(name);checks++;}
  [STAThread] public static int Main(string[] args){
    HostPolicy.SourcePath=args[0];
    long now=Data.Now;
    Yes(Data.Temperature(0)==null && Data.Temperature(Double.NaN)==null && Data.Temperature(Double.PositiveInfinity)==null,"unknown and invalid sensors stay missing");
    Yes(Data.Temperature(105)==105 && Data.Temperature(126)==null,"physical reading bounds");
    Yes(Data.Parse("{\"unixMs\":"+(now+1)+",\"cpuC\":70}",now)==null,"future sample refused");
    var sample=Data.Parse("{\"unixMs\":"+now+",\"cpuC\":99,\"cpuTemperatureValid\":false,\"gpuLenovoC\":0}",now);
    Yes(sample!=null && sample.cpuC==null && sample.gpuC==null,"sensor validity honored");
    sample=Data.Parse("{\"unixMs\":"+now+",\"cpuC\":70,\"eppPercent\":70,\"epp1Percent\":70,\"acPower\":true,\"systemDriveFreeBytes\":442381631488}",now);
    Yes(Data.Epp(sample)=="70 · AC" && Data.FreeSpace(sample)=="412 GB free","EPP and free space shown");
    sample=Data.Parse("{\"unixMs\":"+now+",\"cpuC\":70,\"eppPercent\":50,\"epp1Percent\":25,\"acPower\":false}",now);
    Yes(Data.Epp(sample)=="50 / 25 · battery" && Data.FreeSpace(sample)=="—","differing class 1 preference and battery shown");
    sample=Data.Parse("{\"unixMs\":"+now+",\"cpuC\":70,\"eppPercent\":101,\"acPower\":\"yes\",\"systemDriveFreeBytes\":-1}",now);
    Yes(sample.eppPercent==null && sample.acPower==null && sample.systemDriveFreeBytes==null && Data.Epp(sample)=="—","invalid power and disk readings stay missing");
    sample=new Reading{unixMs=now,cpuC=74,gpuC=null};
    Yes(Data.Fresh(sample,now+6000) && !Data.Fresh(sample,now+6001) && !Data.Fresh(sample,now-1),"freshness boundary");
    var many=Enumerable.Range(0,4000).Select(i=>new Reading{unixMs=now-i*1000,cpuC=70}).ToList();
    many.Add(new Reading{unixMs=now,cpuC=75});many.Add(new Reading{unixMs=now+1,cpuC=100});
    var window=Data.Trim(many,now);
    Yes(window.Count<=1800 && window.Last().cpuC==75 && window.First().unixMs>=now-Data.WindowMs,"rolling bounded deduplication");
    string root=Path.Combine(Path.GetTempPath(),"berry-widget-check-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(root);
    try{
      string path=Path.Combine(root,"history.jsonl");Data.SaveHistory(path,new[]{sample});
      File.AppendAllText(path,"partial {\n");
      var loaded=Data.LoadHistory(root,path,now);
      Yes(loaded.Count==1 && loaded[0].cpuC==74 && loaded[0].gpuC==null,"retained history and malformed tail");
      Data.SaveHistory(path,new[]{new Reading{unixMs=now,cpuC=80}});
      Yes(Data.LoadHistory(root,path,now).Single().cpuC==80,"atomic history replacement");
      string settings=Path.Combine(root,"settings.json");Data.Atomic(settings,new{x=12});Data.Atomic(settings,new{x=13});
      Yes(Data.ReadShared(settings).Contains("13"),"atomic settings replacement");
      var mode=new WorkloadMode(root);
      Yes(mode.Read()=="guarded","new user starts guarded");
      mode.Select("unrestricted");
      Yes(new WorkloadMode(root).Read()=="unrestricted","mode is shared and survives reopening");
      File.WriteAllText(Path.Combine(root,"mode"),"invalid");
      Yes(mode.Read()=="unrestricted" && mode.Error!=null,"invalid mode retains last accepted choice");
      mode.Select("guarded");
      using(var show=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.AutoReset))
      using(var widget=new Widget(root,Path.Combine(root,"state"),null,path,0,show)) {
        widget.Show();System.Windows.Forms.Application.DoEvents();
        ((System.Windows.Forms.RadioButton)widget.Controls["unrestricted"]).PerformClick();
        Yes(mode.Read()=="unrestricted","widget click immediately publishes unrestricted policy");
        ((System.Windows.Forms.RadioButton)widget.Controls["guarded"]).PerformClick();
        Yes(mode.Read()=="guarded","widget click immediately restores guarded policy");
        widget.Close();
      }
      string policy=Path.Combine(root,"limits.json");
      string original=File.ReadAllText(args[0]);File.WriteAllText(policy,original);
      HostPolicy.SourcePath=policy;
      var accepted=HostPolicy.Current;
      var invalidUpdates=new List<string>{"{}","{broken","{\"revision\":8}"};
      var serializer=new JavaScriptSerializer();
      var limits=(Dictionary<string,object>)serializer.DeserializeObject(original);
      var temperature=(Dictionary<string,object>)limits["temperature"];
      temperature.Remove("recoverySeconds");invalidUpdates.Add(serializer.Serialize(limits));
      temperature["recoverySeconds"]=temperature["freshSeconds"];invalidUpdates.Add(serializer.Serialize(limits));
      temperature["recoverySeconds"]=1;invalidUpdates.Add(serializer.Serialize(limits));
      foreach(string invalid in invalidUpdates) {
        File.WriteAllText(policy,invalid);
        Yes(Object.ReferenceEquals(HostPolicy.Current,accepted),"invalid policy update keeps accepted settings without UI exception");
      }
      File.WriteAllText(policy,original+"\n");
      Yes(HostPolicy.Current.Sha256!=accepted.Sha256 && HostPolicy.Current.N("temperature.backoffAboveC")==105,"valid update reloads after refusal");
    }finally{Directory.Delete(root,true);}
    Console.WriteLine("{\"passed\":"+checks+"}");return 0;
  }
}
