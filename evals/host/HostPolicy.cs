using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Web.Script.Serialization;

// The numeric limits remain administrator-owned. Choosing either installed
// behavior is a per-user action shared immediately with every workload owner.
public sealed class WorkloadMode {
  readonly string path;
  public string Value {get; private set;}
  public string Error {get; private set;}
  public WorkloadMode(string directory) {path=Path.Combine(directory,"mode");Value="guarded";}
  public string Read() {
    try {
      string value;
      using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
      using(var reader=new StreamReader(stream))value=reader.ReadToEnd().Trim();
      if(value!="guarded" && value!="unrestricted")throw new InvalidDataException("Unknown workload mode");
      Value=value;Error=null;
    } catch(FileNotFoundException) {Value="guarded";Error=null;}
      catch(DirectoryNotFoundException) {Value="guarded";Error=null;}
      catch(Exception error) {
        if(!(error is IOException || error is InvalidDataException || error is UnauthorizedAccessException))throw;
        Error=error.Message;
      }
    return Value;
  }
  public void Select(string value) {
    if(value!="guarded" && value!="unrestricted")throw new ArgumentException("Unknown workload mode");
    Directory.CreateDirectory(Path.GetDirectoryName(path));
    string temporary=path+"."+Guid.NewGuid().ToString("N")+".tmp";
    try {
      File.WriteAllText(temporary,value+"\n",new System.Text.UTF8Encoding(false));
      if(File.Exists(path))File.Replace(temporary,path,null);else File.Move(temporary,path);
      Value=value;Error=null;
    } finally {if(File.Exists(temporary))File.Delete(temporary);}
  }
}

// Shared by the Windows workload job and the temperature widget. No policy
// defaults live in the executables: the installed limits.json owns all values.
public sealed class HostPolicy {
  public static string SourcePath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "BerryWorkloads", "limits.json");
  static HostPolicy cached;
  static string cachedPath;
  static DateTime modified;
  static long length;
  static string rejected;
  readonly Dictionary<string,object> values;
  public readonly string Sha256;
  public static HostPolicy Current {
    get {
      try {
        var info=new FileInfo(SourcePath);
        if(cached==null || cachedPath!=SourcePath || info.LastWriteTimeUtc!=modified || info.Length!=length) {
          var next=new HostPolicy(File.ReadAllBytes(SourcePath));
          cached=next;cachedPath=SourcePath;modified=info.LastWriteTimeUtc;length=info.Length;
        }
        rejected=null;
      } catch(Exception error) {
        if(cached==null || cachedPath!=SourcePath || !(error is IOException || error is InvalidDataException || error is UnauthorizedAccessException || error is ArgumentException || error is InvalidOperationException || error is FormatException || error is OverflowException))throw;
        if(rejected!=error.Message)Console.Error.WriteLine("[host] policy update refused; retaining accepted settings: "+error.Message);
        rejected=error.Message;
      }
      return cached;
    }
  }
  public HostPolicy(byte[] source) {
    values=new JavaScriptSerializer().DeserializeObject(System.Text.Encoding.UTF8.GetString(source).TrimStart('\uFEFF')) as Dictionary<string,object>;
    if(values==null)throw new InvalidDataException("Missing workload policy");
    Validate(values);
    foreach(var path in "revision cpu.initial cpu.maximum cpu.growthStep cpu.growthSeconds cpu.ordinaryFloor cpu.critical cpu.reductionFactor cpu.resourceReductionSeconds cpu.resourceFloor cpu.maximumWorkers temperature.minimumC temperature.maximumC temperature.freshSeconds temperature.backoffAboveC pressure.minimumAvailableBytes pressure.memoryPsiPercent pressure.cpuPsiPercent pressure.cpuBusyFraction pressure.ioPsiPercent linux.memoryBytes linux.swapBytes linux.jobMemoryBytes linux.tasks linux.jobTasks linux.controlCpuWeight linux.jobOomScore windows.maximumCpus windows.criticalShare windows.collectorLifetimeSeconds lifecycle.sampleSeconds lifecycle.heartbeatSeconds lifecycle.idleSeconds lifecycle.sensorStartupSeconds lifecycle.queueSeconds lifecycle.queueMaximum lifecycle.cancelGraceSeconds lifecycle.commandSeconds lifecycle.connectSeconds lifecycle.requestSeconds lifecycle.requestBytes lifecycle.serviceStopSeconds lifecycle.containerStopSeconds lifecycle.cleanupQuerySeconds lifecycle.cleanupStopSeconds journal.days journal.directoryBytes journal.reserveBytes journal.fileBytes journal.retentionSeconds journal.topProcesses journal.maximumFanRpm widget.windowSeconds widget.maximumSamples widget.historyFiles widget.refreshSeconds widget.saveSeconds widget.collectorRetrySeconds widget.collectorStartSeconds".Split(' '))N(path);
    foreach(var path in "revision cpu.maximumWorkers linux.memoryBytes linux.swapBytes linux.jobMemoryBytes linux.tasks linux.jobTasks linux.controlCpuWeight linux.jobOomScore lifecycle.queueMaximum lifecycle.requestBytes journal.directoryBytes journal.reserveBytes journal.fileBytes journal.topProcesses journal.maximumFanRpm widget.maximumSamples widget.historyFiles".Split(' '))Require(N(path)==Math.Floor(N(path)));
    Require(N("cpu.critical")<=N("cpu.ordinaryFloor") && N("cpu.ordinaryFloor")<=N("cpu.initial") && N("cpu.initial")<=N("cpu.maximum"));
    Require(N("cpu.resourceFloor")<=N("cpu.ordinaryFloor") && N("cpu.reductionFactor")<1 && N("windows.criticalShare")<=1);
    Require(N("temperature.minimumC")<N("temperature.backoffAboveC") && N("temperature.backoffAboveC")<N("temperature.maximumC"));
    Require(N("lifecycle.sampleSeconds")<N("temperature.freshSeconds") && N("temperature.freshSeconds")<N("lifecycle.heartbeatSeconds"));
    Require(N("temperature.freshSeconds")<N("temperature.recoverySeconds"));
    Require(N("journal.fileBytes")<=N("journal.reserveBytes") && N("journal.reserveBytes")<N("journal.directoryBytes"));
    Require(N("linux.jobMemoryBytes")<=N("linux.memoryBytes") && N("linux.jobTasks")<=N("linux.tasks"));
    using(var sha=SHA256.Create())Sha256=BitConverter.ToString(sha.ComputeHash(source)).Replace("-","").ToLowerInvariant();
  }
  static void Require(bool condition) {if(!condition)throw new InvalidDataException("Inconsistent workload policy limits");}
  static void Validate(Dictionary<string,object> value) {
    Require(value.Count>0);
    foreach(var item in value.Values) {
      var child=item as Dictionary<string,object>;
      if(child!=null) {Validate(child);continue;}
      Require(item is int || item is long || item is decimal || item is double);
      double number=Convert.ToDouble(item,CultureInfo.InvariantCulture);
      Require(number>0 && !Double.IsNaN(number) && !Double.IsInfinity(number));
    }
  }
  public double N(string path) {
    object value=values;
    foreach(var key in path.Split('.')) {
      var map=value as Dictionary<string,object>;
      if(map==null || !map.TryGetValue(key,out value))throw new InvalidDataException("Missing policy parameter: "+path);
    }
    return Convert.ToDouble(value,CultureInfo.InvariantCulture);
  }
  public int I(string path) {double value=N(path);Require(value==Math.Floor(value));return checked((int)value);}
}
