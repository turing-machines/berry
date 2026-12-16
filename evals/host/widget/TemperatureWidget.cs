using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace BerryTemperature {
  public sealed class Reading {
    public long unixMs;
    public double? cpuC, gpuC, eppPercent, epp1Percent, systemDriveFreeBytes;
    public bool? acPower;
  }

  public static class Data {
    static HostPolicy limits;
    public static HostPolicy Limits {get{return limits??(limits=HostPolicy.Current);}set{limits=value;}}
    public static long WindowMs {get{return (long)(Limits.N("widget.windowSeconds")*1000);}}
    public static long Now { get { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); } }
    public static string ReadShared(string path) {
      using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
      using (var reader = new StreamReader(stream)) return reader.ReadToEnd();
    }
    public static object Get(Dictionary<string,object> value, string key) {
      object result; return value.TryGetValue(key, out result) ? result : null;
    }
    public static double? Number(object value, double minimum, double maximum) {
      double n;
      if (value == null || value is bool || !Double.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out n)
          || Double.IsNaN(n) || Double.IsInfinity(n) || n < minimum || n > maximum) return null;
      return n;
    }
    public static double? Temperature(object value) { return Number(value, Limits.N("temperature.minimumC"), Limits.N("temperature.maximumC")); }
    // The collector reads EPP for the current power source; class 1 is shown
    // only where Windows applies a different preference to it.
    public static string Epp(Reading r) {
      if (r == null || !r.eppPercent.HasValue) return "—";
      string value = r.eppPercent.Value.ToString("0", CultureInfo.InvariantCulture);
      if (r.epp1Percent.HasValue && r.epp1Percent != r.eppPercent) value += " / " + r.epp1Percent.Value.ToString("0", CultureInfo.InvariantCulture);
      return value + (r.acPower == true ? " · AC" : r.acPower == false ? " · battery" : "");
    }
    public static string FreeSpace(Reading r) {
      return r == null || !r.systemDriveFreeBytes.HasValue ? "—" : (r.systemDriveFreeBytes.Value / (1L << 30)).ToString("0", CultureInfo.InvariantCulture) + " GB free";
    }
    public static Reading Parse(string text, long now) {
      var value = new JavaScriptSerializer().DeserializeObject(text) as Dictionary<string,object>;
      if (value == null) return null;
      long stamp;
      if (!Int64.TryParse(Convert.ToString(Get(value,"unixMs"), CultureInfo.InvariantCulture), out stamp) || stamp > now || stamp < now - WindowMs) return null;
      var valid = Get(value,"cpuTemperatureValid");
      return new Reading { unixMs = stamp, cpuC = valid is bool && !(bool)valid ? null : Temperature(Get(value,"cpuC")),
        gpuC = Temperature(Get(value,"gpuC") ?? Get(value,"gpuLenovoC")), eppPercent = Number(Get(value,"eppPercent"),0,100),
        epp1Percent = Number(Get(value,"epp1Percent"),0,100), systemDriveFreeBytes = Number(Get(value,"systemDriveFreeBytes"),0,Double.MaxValue),
        acPower = Get(value,"acPower") as bool? };
    }
    public static bool Fresh(Reading reading, long now) { return reading != null && now >= reading.unixMs && now - reading.unixMs <= Limits.N("temperature.freshSeconds")*1000; }
    public static void Atomic(string path, object value) {
      string temporary = path + ".tmp";
      File.WriteAllText(temporary, new JavaScriptSerializer().Serialize(value), new UTF8Encoding(false));
      if (File.Exists(path)) File.Replace(temporary, path, null); else File.Move(temporary, path);
    }
    public static List<Reading> Trim(IEnumerable<Reading> values, long now) {
      return values.Where(r => r != null && r.unixMs >= now - WindowMs && r.unixMs <= now)
        .GroupBy(r => r.unixMs).Select(g => g.Last()).OrderBy(r => r.unixMs).Reverse().Take(Limits.I("widget.maximumSamples")).Reverse().ToList();
    }
    public static List<Reading> LoadHistory(string directory, string cache, long now) {
      var values = new List<Reading>();
      if (File.Exists(cache)) ReadLines(cache, now, values);
      if (Directory.Exists(directory)) {
        var files = new DirectoryInfo(directory).GetFiles("windows-*.jsonl").Where(f => new DateTimeOffset(f.LastWriteTimeUtc).ToUnixTimeMilliseconds() >= now-WindowMs)
          .OrderByDescending(f => f.LastWriteTimeUtc).Take(Limits.I("widget.historyFiles"));
        foreach (var file in files) ReadLines(file.FullName, now, values);
      }
      return Trim(values,now);
    }
    static void ReadLines(string path, long now, List<Reading> values) {
      try {
        using (var stream = new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)) {
          if (stream.Length > Limits.N("journal.fileBytes")) stream.Seek(-(long)Limits.N("journal.fileBytes"),SeekOrigin.End);
          using (var reader = new StreamReader(stream)) {
            if (stream.Position > 0) reader.ReadLine();
            string line;
            while ((line=reader.ReadLine()) != null) {
              if (line.Length > 128*1024) continue;
              try { var r=Parse(line,now); if(r!=null) values.Add(r); } catch(ArgumentException){} catch(InvalidOperationException){}
            }
          }
        }
      } catch(IOException){} catch(UnauthorizedAccessException){}
    }
    public static void SaveHistory(string path, IEnumerable<Reading> readings) {
      string temporary=path+".tmp"; var json=new JavaScriptSerializer();
      using (var writer=new StreamWriter(temporary,false,new UTF8Encoding(false))) foreach(var r in readings) writer.WriteLine(json.Serialize(r));
      if(File.Exists(path)) File.Replace(temporary,path,null); else File.Move(temporary,path);
    }
    public static string Identity(string path) {
      using(var sha=SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(path).ToUpperInvariant()))).Replace("-","").Substring(0,24);
    }
  }

  public sealed class Widget : Form {
    readonly string directory, state, capture, fixture;
    readonly int exitAfter;
    readonly long started=Data.Now, processStarted;
    readonly int pid=Process.GetCurrentProcess().Id;
    readonly System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer();
    readonly WorkloadMode workloadMode;
    readonly RadioButton guardedMode=new RadioButton(), unrestrictedMode=new RadioButton();
    readonly System.Windows.Forms.Label modeStatus=new System.Windows.Forms.Label();
    readonly NotifyIcon tray=new NotifyIcon();
    readonly ToolTip tooltip=new ToolTip();
    readonly EventWaitHandle showEvent;
    readonly AutoResetEvent closed=new AutoResetEvent(false);
    readonly ToolStripMenuItem pinned=new ToolStripMenuItem("Always on top");
    readonly RectangleF chart=new RectangleF(24,126,336,72);
    readonly Color cpuColor=Color.FromArgb(255,162,97), gpuColor=Color.FromArgb(83,201,219), dim=Color.FromArgb(151,166,188);
    List<Reading> readings=new List<Reading>();
    Reading latest;
    bool busy, loaded, captured, ending;
    long lastSave, lastTask;
    string readError;
    Icon ownedIcon;

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h,int attribute,ref int value,int size);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);

    public Widget(string telemetry,string stateDirectory,string snapshot,string input,int duration,EventWaitHandle show) {
      directory=telemetry; state=stateDirectory; capture=snapshot; fixture=input; exitAfter=duration; showEvent=show;
      processStarted=new DateTimeOffset(Process.GetCurrentProcess().StartTime.ToUniversalTime()).ToUnixTimeMilliseconds();
      Directory.CreateDirectory(state);
      Text="Temperature · Berry"; BackColor=Color.FromArgb(20,27,39); ForeColor=Color.White;
      ClientSize=new Size(384,344); FormBorderStyle=FormBorderStyle.FixedSingle;
      MaximizeBox=false; MinimizeBox=true; ShowInTaskbar=false; TopMost=true;
      StartPosition=FormStartPosition.Manual; AutoScaleMode=AutoScaleMode.Dpi; DoubleBuffered=true;
      var area=Screen.PrimaryScreen.WorkingArea;
      Location=new Point(area.Right-Width-24,area.Bottom-Height-24);
      LoadSettings();
      ownedIcon=MakeIcon(); Icon=ownedIcon; tray.Icon=ownedIcon; tray.Visible=true; tray.Text="Temperature · Berry";
      var menu=new ContextMenuStrip();
      menu.Items.Add("Show widget",null,delegate { Restore(); });
      pinned.CheckOnClick=true; pinned.Checked=TopMost;
      pinned.CheckedChanged+=delegate { TopMost=pinned.Checked; SaveSettings(); };
      menu.Items.Add(pinned); menu.Items.Add("Minimize to tray",null,delegate { Hide(); });
      menu.Items.Add(new ToolStripSeparator()); menu.Items.Add("Close",null,delegate { Close(); });
      tray.ContextMenuStrip=menu; tray.DoubleClick+=delegate { Restore(); }; ContextMenuStrip=menu;
      workloadMode=new WorkloadMode(directory);
      ConfigureMode(guardedMode,"Guarded","guarded",20);
      ConfigureMode(unrestrictedMode,"Unrestricted","unrestricted",196);
      modeStatus.SetBounds(20,312,344,24);modeStatus.ForeColor=dim;modeStatus.Font=new Font("Segoe UI",8);
      Controls.Add(modeStatus);RefreshMode();
      timer.Interval=(int)(Data.Limits.N("widget.refreshSeconds")*1000); timer.Tick+=delegate { Tick(); }; timer.Start();
      Shown+=delegate { int dark=1; try {DwmSetWindowAttribute(Handle,20,ref dark,4);} catch(DllNotFoundException){} Tick(); };
      Resize+=delegate { if(WindowState==FormWindowState.Minimized) Hide(); };
      var listener=new Thread(delegate() {
        while(WaitHandle.WaitAny(new WaitHandle[]{showEvent,closed})==0) {
          try { if(IsHandleCreated && !IsDisposed) BeginInvoke((Action)Restore); } catch(InvalidOperationException){}
        }
      }); listener.IsBackground=true; listener.Start();
    }
    void ConfigureMode(RadioButton button,string label,string value,int left) {
      button.Name=value;button.Text=label;button.AccessibleName="Workload policy: "+label;
      button.Appearance=Appearance.Button;button.TextAlign=ContentAlignment.MiddleCenter;
      button.FlatStyle=FlatStyle.Flat;button.SetBounds(left,270,168,32);
      button.Click+=delegate {
        try {workloadMode.Select(value);}
        catch(Exception error) {
          if(!(error is IOException || error is UnauthorizedAccessException))throw;
          modeStatus.Text="Could not apply policy: "+error.Message;
          return;
        }
        RefreshMode();
      };
      Controls.Add(button);
    }
    void RefreshMode() {
      string mode=workloadMode.Read();
      guardedMode.Checked=mode=="guarded";unrestrictedMode.Checked=mode=="unrestricted";
      guardedMode.BackColor=guardedMode.Checked?Color.FromArgb(43,56,75):BackColor;
      unrestrictedMode.BackColor=unrestrictedMode.Checked?Color.FromArgb(43,56,75):BackColor;
      modeStatus.Text=workloadMode.Error!=null?"Policy unavailable: "+workloadMode.Error:
        mode=="unrestricted"?"No workload queue or capacity limits":"Shared CPU, memory and sensor limits";
    }
    static Icon MakeIcon() {
      using(var bmp=new Bitmap(32,32)) {
        using(var g=Graphics.FromImage(bmp)) {
          g.SmoothingMode=SmoothingMode.AntiAlias; g.Clear(Color.Transparent);
          using(var bg=new SolidBrush(Color.FromArgb(20,27,39))) g.FillEllipse(bg,0,0,31,31);
          using(var p=new Pen(Color.FromArgb(255,162,97),4)) {g.DrawLine(p,16,7,16,22);g.DrawEllipse(p,11,19,10,9);}
        }
        IntPtr handle=bmp.GetHicon(); try {return (Icon)Icon.FromHandle(handle).Clone();} finally {DestroyIcon(handle);}
      }
    }
    void Restore() { Show(); WindowState=FormWindowState.Normal; Activate(); }
    void LoadSettings() {
      try {
        var settings=new JavaScriptSerializer().DeserializeObject(Data.ReadShared(Path.Combine(state,"settings.json"))) as Dictionary<string,object>;
        if(settings==null)return;
        var point=new Point(Convert.ToInt32(Data.Get(settings,"x")),Convert.ToInt32(Data.Get(settings,"y")));
        if(Screen.AllScreens.Any(s=>s.WorkingArea.Contains(new Rectangle(point,Size)))) Location=point;
        if(Data.Get(settings,"topMost") is bool) TopMost=(bool)settings["topMost"];
      } catch(Exception ex) { if(!(ex is IOException || ex is UnauthorizedAccessException || ex is ArgumentException || ex is InvalidOperationException || ex is FormatException)) throw; }
    }
    void SaveSettings() {
      if(WindowState!=FormWindowState.Normal)return;
      try { Data.Atomic(Path.Combine(state,"settings.json"),new {x=Location.X,y=Location.Y,topMost=TopMost}); }
      catch(IOException){} catch(UnauthorizedAccessException){}
    }
    void Tick() {
      if(ending)return;
      Data.Limits=HostPolicy.Current;
      RefreshMode();
      timer.Interval=(int)(Data.Limits.N("widget.refreshSeconds")*1000);
      long now=Data.Now;
      Invalidate();
      if(capture!=null && loaded && !captured && now-started>=4000) {
        captured=true;
        using(var bitmap=new Bitmap(Width,Height)) { DrawToBitmap(bitmap,new Rectangle(0,0,Width,Height)); bitmap.Save(capture); }
        Data.Atomic(capture+".json",new {pid=pid,executable=Application.ExecutablePath,cpuC=Data.Fresh(latest,now)?latest.cpuC:null,
          gpuC=Data.Fresh(latest,now)?latest.gpuC:null,eppPercent=Data.Fresh(latest,now)?latest.eppPercent:null,
          systemDriveFreeBytes=Data.Fresh(latest,now)?latest.systemDriveFreeBytes:null,samples=readings.Count,topMost=TopMost,width=ClientSize.Width,height=ClientSize.Height,
          observedUnixMs=now,sensorUnixMs=latest==null?(long?)null:latest.unixMs,source=fixture==null?"live":"fixture",policySha256=Data.Limits.Sha256,
          workloadMode=workloadMode.Value,modeError=workloadMode.Error});
      }
      if(exitAfter>0 && now-started>=exitAfter) { Close(); return; }
      if(busy)return;
      busy=true; bool first=!loaded; var saved=new List<Reading>(readings); bool persist=now-lastSave>=Data.Limits.N("widget.saveSeconds")*1000;
      if(persist)lastSave=now;
      Task.Run(delegate {
        Reading incoming=null; List<Reading> history=null; string error=null;
        try {
          if(first) history=fixture!=null ? Data.LoadHistory(Path.GetDirectoryName(fixture),fixture,now) : Data.LoadHistory(directory,Path.Combine(state,"history.jsonl"),now);
          if(fixture==null) {
            Data.Atomic(Path.Combine(state,"heartbeat.json"),new {unixMs=now,pid=pid,startedUnixMs=processStarted});
            try {incoming=Data.Parse(Data.ReadShared(Path.Combine(directory,"latest.json")),Data.Now);} catch(IOException){} catch(ArgumentException){} catch(InvalidOperationException){}
            if(!Data.Fresh(incoming,Data.Now) && now-lastTask>=Data.Limits.N("widget.collectorRetrySeconds")*1000) {
              lastTask=now;
              var start=new ProcessStartInfo("schtasks.exe","/Run /TN BerryWorkloadTelemetry") {UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
              using(var child=Process.Start(start)) {
                if(!child.WaitForExit((int)(Data.Limits.N("widget.collectorStartSeconds")*1000))) {child.Kill();error="Collector is not responding";}
                else if(child.ExitCode!=0) error="Collector unavailable";
              }
            }
            if(persist)Data.SaveHistory(Path.Combine(state,"history.jsonl"),Data.Trim(saved,now));
          } else if(history!=null) incoming=history.LastOrDefault();
        } catch(Exception ex) {error=ex is UnauthorizedAccessException?"No access to data":"Data temporarily unavailable";}
        try { BeginInvoke((Action)delegate {
          if(ending)return;
          if(history!=null)readings=history;
          if(incoming!=null) { latest=incoming; readings.Add(incoming); }
          readings=Data.Trim(readings,Data.Now); readError=error; loaded=true; busy=false;
          bool fresh=Data.Fresh(latest,Data.Now);
          tray.Text="CPU "+(fresh?Degrees(latest.cpuC):"—")+" · GPU "+(fresh?Degrees(latest.gpuC):"—"); Invalidate();
        }); } catch(InvalidOperationException){}
      });
    }
    static string Degrees(double? value) { return value.HasValue?value.Value.ToString("0",CultureInfo.InvariantCulture)+"°":"—"; }
    void Label(Graphics g,string text,float size,Color color,float x,float y) {
      using(var font=new Font("Segoe UI",size,FontStyle.Regular,GraphicsUnit.Pixel)) using(var brush=new SolidBrush(color)) g.DrawString(text,font,brush,x,y);
    }
    protected override void OnPaint(PaintEventArgs e) {
      base.OnPaint(e); var g=e.Graphics; float scale=ClientSize.Width/384f; g.ScaleTransform(scale,scale);g.SmoothingMode=SmoothingMode.AntiAlias;
      long now=Data.Now; bool fresh=Data.Fresh(latest,now);
      Label(g,"CPU",12,dim,20,12); Label(g,"GPU",12,dim,213,12);
      Label(g,fresh?Degrees(latest.cpuC):"—",44,cpuColor,16,29);
      Label(g,fresh?Degrees(latest.gpuC):"—",44,gpuColor,209,29);
      Label(g,"LAST "+(Data.WindowMs/60000.0).ToString("0.#",CultureInfo.InvariantCulture)+" MIN",10,dim,20,103);
      var valid=readings.Where(r=>r.cpuC.HasValue).ToList();
      if(valid.Count>0)Label(g,"peak "+Degrees(valid.Max(r=>r.cpuC)),10,dim,298,103);
      using(var pen=new Pen(Color.FromArgb(43,56,75),1))foreach(int temp in new[]{40,70,100}) {
        float y=Y(temp);g.DrawLine(pen,chart.Left,y,chart.Right,y);Label(g,temp.ToString(),8,dim,2,y-5);
      }
      DrawSeries(g,now,cpuColor,r=>r.cpuC); DrawSeries(g,now,gpuColor,r=>r.gpuC);
      Label(g,"−"+(Data.WindowMs/60000.0).ToString("0.#",CultureInfo.InvariantCulture)+" min",9,dim,20,202);Label(g,"−"+(Data.WindowMs/120000.0).ToString("0.#",CultureInfo.InvariantCulture),9,dim,177,202);Label(g,"now",9,dim,330,202);
      string status=!loaded?"Loading history…":fresh?"Updated "+DateTimeOffset.FromUnixTimeMilliseconds(latest.unixMs).LocalDateTime.ToString("HH:mm:ss"):
        readError??"No fresh sensor data";
      Label(g,status,10,fresh?dim:Color.FromArgb(242,181,109),20,224);
      Label(g,"EPP "+(fresh?Data.Epp(latest):"—"),16,ForeColor,20,244);
      Label(g,"Disk "+Environment.GetEnvironmentVariable("SystemDrive")+" "+(fresh?Data.FreeSpace(latest):"—"),16,ForeColor,196,244);
      if(fresh && !latest.gpuC.HasValue)Label(g,"GPU asleep / unavailable",9,dim,221,85);
    }
    float Y(double temperature) {return chart.Bottom-(float)((temperature-40)/70)*chart.Height;}
    void DrawSeries(Graphics g,long now,Color color,Func<Reading,double?> select) {
      Reading previous=null;
      var clip=g.Save();g.SetClip(chart);
      using(var pen=new Pen(color,1.65f)) foreach(var r in readings) {
        var value=select(r);
        if(previous!=null && value.HasValue && select(previous).HasValue && r.unixMs-previous.unixMs<=Data.Limits.N("temperature.freshSeconds")*1000) {
          float x1=chart.Right-(now-previous.unixMs)/(float)Data.WindowMs*chart.Width;
          float x2=chart.Right-(now-r.unixMs)/(float)Data.WindowMs*chart.Width;
          g.DrawLine(pen,x1,Y(select(previous).Value),x2,Y(value.Value));
        }
        previous=r;
      }
      g.Restore(clip);
    }
    protected override void OnMouseMove(MouseEventArgs e) {
      base.OnMouseMove(e);float scale=ClientSize.Width/384f;var point=new PointF(e.X/scale,e.Y/scale);
      if(!chart.Contains(point)||readings.Count==0){tooltip.SetToolTip(this,"");return;}
      long stamp=Data.Now-(long)((chart.Right-point.X)/chart.Width*Data.WindowMs);
      var r=readings.OrderBy(x=>Math.Abs(x.unixMs-stamp)).First();
      string text=Math.Abs(r.unixMs-stamp)>Data.Limits.N("temperature.freshSeconds")*1000?"No readings":DateTimeOffset.FromUnixTimeMilliseconds(r.unixMs).LocalDateTime.ToString("HH:mm:ss")+"   CPU "+Degrees(r.cpuC)+"   GPU "+Degrees(r.gpuC);
      tooltip.SetToolTip(this,text);
    }
    protected override void OnFormClosing(FormClosingEventArgs e) {
      ending=true;timer.Stop();closed.Set();SaveSettings();
      if(fixture==null) {
        try {File.Delete(Path.Combine(state,"heartbeat.json"));Data.SaveHistory(Path.Combine(state,"history.jsonl"),Data.Trim(readings,Data.Now));} catch(IOException){} catch(UnauthorizedAccessException){}
      }
      tray.Visible=false;tray.Dispose();ownedIcon.Dispose();tooltip.Dispose();timer.Dispose();base.OnFormClosing(e);
    }
  }

  public static class Program {
    [STAThread] public static int Main(string[] args) {
      string baseDir=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"BerryDiagnostics");
      string state=Path.Combine(baseDir,"temperature-widget"), telemetry=Path.Combine(baseDir,"workloads"),capture=null,fixture=null;
      int duration=0;
      for(int i=0;i<args.Length;i++) {
        if(i+1>=args.Length)return 2;
        string key=args[i],value=args[++i];
        if(key=="--state-dir")state=value;else if(key=="--telemetry-dir")telemetry=value;else if(key=="--capture")capture=value;
        else if(key=="--fixture")fixture=value;else if(key=="--policy")HostPolicy.SourcePath=value;else if(key=="--exit-after")duration=Int32.Parse(value,CultureInfo.InvariantCulture);else return 2;
      }
      string identity="Local\\BerryTemperature-"+Data.Identity(state);bool own;
      using(var mutex=new Mutex(true,identity,out own)) using(var show=new EventWaitHandle(false,EventResetMode.AutoReset,identity+"-show")) {
        if(!own){show.Set();return 0;}
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        try {Application.Run(new Widget(telemetry,state,capture,fixture,duration,show));return 0;}
        catch(Exception ex) {MessageBox.Show("Could not open the widget: "+ex.Message,"Temperature · Berry",MessageBoxButtons.OK,MessageBoxIcon.Error);return 1;}
        finally{mutex.ReleaseMutex();}
      }
    }
  }
}
