/**
 * Curated built-in board seed faces and layouts.
 *
 * Design contract (see docs/gui/widgets.md):
 * - Zero external network, CDN, or npm dependencies (fully offline).
 * - Theme-adaptive via host-injected CSS tokens (--bg, --bg-raised, --fg,
 *   --fg-muted, --fg-faint, --border, --accent, --color-success/warning/danger).
 * - Two font weights (400 / 500), tabular numerals on every figure, sentence case.
 * - Sized so every card fits its exact BASE_W grid slot with zero scrollbars.
 * - Every seed card carries structured `preview` metadata so BoardHome renders
 *   sharp, zero-iframe, zero-timer pure-DOM miniature thumbnails.
 */

export type BoardPreviewKind =
	| "clock"
	| "fx"
	| "list"
	| "spark"
	| "gauge"
	| "heat"
	| "donut"
	| "ring"
	| "bars"
	| "note"
	| "wave"
	| "heatmap"
	| "steps"
	| "calendar"
	| "woodblock"
	| "quote"
	| "kpi";

export interface BoardPreviewSpec {
	kind: BoardPreviewKind;
	label: string;
	value?: string;
	delta?: string;
	deltaTone?: "up" | "down" | "neutral";
	sub?: string;
	points?: number[];
	rows?: Array<{ name: string; value?: string; done?: boolean; tone?: "up" | "down" | "ok" | "warn" | "bad" }>;
	ratio?: number;
	accent?: string;
}

export interface SeedFaceDef {
	id: string;
	initial: Record<string, unknown>;
	preview: BoardPreviewSpec;
	page(): string;
}

export interface SeedCardSpec {
	face: string;
	title: string;
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface SeedBoardSpec {
	id: string;
	titleKey: string;
	subtitleKey: string;
	theme: "finance" | "workbench" | "engineering" | "life";
	cards: SeedCardSpec[];
}

export const BUILTIN_BOARD_IDS = new Set(["finance", "hello", "dev-pulse", "life-hub"]);

function seedPage(body: string, script: string, extraCss = ""): string {
	return `<!doctype html><html><head><meta charset="utf-8"><style>
:root{
  --ok:var(--color-success,#30a46c);
  --bad:var(--color-danger,#e5484d);
  --warn:var(--color-warning,#f5a524);
  --info:var(--color-info,#4f9cf9);
  --ac:var(--accent,#d49b6a);
  --ink:var(--fg,#e8e8ea);
  --ink2:var(--fg-muted,rgba(232,232,234,.72));
  --ink3:var(--fg-faint,rgba(232,232,234,.48));
  --line:var(--border,rgba(255,255,255,.09));
  --well:color-mix(in oklab,var(--ink) 6%,transparent);
  --well2:color-mix(in oklab,var(--ink) 10%,transparent);
}
*{box-sizing:border-box}
html,body{height:100%;overflow:hidden;margin:0;background:transparent;color:var(--ink);font:400 12.5px/1.45 var(--font-sans,system-ui,-apple-system,sans-serif);-webkit-font-smoothing:antialiased}
.wrap{height:100%;display:flex;flex-direction:column;gap:8px;padding:14px 16px;min-height:0;overflow:hidden}
.head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:none}
.label{margin:0;font-size:11.5px;font-weight:500;color:var(--ink2);letter-spacing:.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sub{font-size:11.5px;color:var(--ink3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.big{font-size:30px;font-weight:500;letter-spacing:-.02em;line-height:1.08;font-variant-numeric:tabular-nums}
.med{font-size:18px;font-weight:500;line-height:1.2;font-variant-numeric:tabular-nums}
.num{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.base{align-items:baseline}
.grow{flex:1;min-height:0;min-width:0}
.up{color:var(--ok)}
.down{color:var(--bad)}
.warn{color:var(--warn)}
.pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:500;background:var(--well);color:var(--ink2);white-space:nowrap}
.pill--up{background:color-mix(in oklab,var(--ok) 15%,transparent);color:var(--ok)}
.pill--down{background:color-mix(in oklab,var(--bad) 15%,transparent);color:var(--bad)}
.pill--warn{background:color-mix(in oklab,var(--warn) 16%,transparent);color:var(--warn)}
.pill--ac{background:color-mix(in oklab,var(--ac) 16%,transparent);color:var(--ac)}
.dot{width:6px;height:6px;border-radius:999px;background:var(--ink3);flex:none}
.dot--ok{background:var(--ok);box-shadow:0 0 6px color-mix(in oklab,var(--ok) 65%,transparent)}
.dot--warn{background:var(--warn)}
.dot--bad{background:var(--bad)}
.tabs{display:inline-flex;gap:2px;padding:2px;border-radius:999px;background:var(--well);flex:none}
.tab{border:0;background:transparent;color:var(--ink2);font:inherit;font-size:11px;font-weight:500;padding:2px 8px;border-radius:999px;cursor:pointer;white-space:nowrap;transition:background 140ms ease,color 140ms ease}
.tab:hover{color:var(--ink)}
.tab.is-on{background:var(--well2);color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;border:1px solid var(--line);border-radius:999px;background:var(--well);color:var(--ink);font:inherit;font-size:11.5px;font-weight:500;padding:4px 10px;cursor:pointer;white-space:nowrap;transition:background 140ms ease,border-color 140ms ease,transform 100ms ease}
.btn:hover{background:var(--well2);border-color:color-mix(in oklab,var(--ink) 18%,transparent)}
.btn:active{transform:scale(.97)}
.btn--primary{background:color-mix(in oklab,var(--ac) 20%,transparent);border-color:color-mix(in oklab,var(--ac) 42%,transparent);color:var(--ink)}
.btn--primary:hover{background:color-mix(in oklab,var(--ac) 28%,transparent)}
.btn--ghost{background:transparent;border-color:transparent;color:var(--ink2);padding:3px 7px}
.btn--ghost:hover{background:var(--well);color:var(--ink)}
.btn.is-on{background:color-mix(in oklab,var(--ac) 18%,transparent);border-color:color-mix(in oklab,var(--ac) 40%,transparent);color:var(--ac)}
.actions{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.bar{height:6px;border-radius:999px;background:var(--well);overflow:hidden}
.bar>i{display:block;height:100%;border-radius:inherit;background:var(--ac);transition:width 220ms cubic-bezier(.22,1,.36,1)}
.field{flex:1;min-width:0;border:1px solid var(--line);border-radius:8px;background:var(--well);color:var(--ink);font:inherit;font-size:12px;padding:4px 9px;outline:none;transition:border-color 140ms ease}
.field:focus{border-color:color-mix(in oklab,var(--ac) 55%,transparent)}
input[type=range]{width:100%;margin:0;accent-color:var(--ac);cursor:pointer}
.tbl{width:100%;border-collapse:collapse;font-size:12px}
.tbl td{padding:5px 0;border-top:1px solid var(--line);vertical-align:middle}
.tbl tr:first-child td{border-top:0}
.tbl tr.is-row{cursor:pointer;transition:background 120ms ease}
.tbl tr.is-row:hover td{background:var(--well)}
.tbl tr.is-on td{background:color-mix(in oklab,var(--ac) 10%,transparent)}
.kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;flex:none}
.kpi{padding:7px 9px;border-radius:8px;background:var(--well);border:1px solid color-mix(in oklab,var(--line) 70%,transparent);min-width:0}
.kpi-k{font-size:10.5px;color:var(--ink3);white-space:nowrap}
.kpi-v{font-size:12.5px;font-weight:500;font-variant-numeric:tabular-nums;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${extraCss}
</style></head><body><div class="wrap">${body}</div><script>${script}</script></body></html>`;
}

// ── 1. Finance faces ────────────────────────────────────────────────────────

function clockPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">全球市场时钟</h3><span class="pill" id="hero-state">--</span></div>
		<div class="row base"><div class="big" id="hero-time">--:--</div><div class="sub" id="hero-city">上海 · CST</div></div>
		<div class="list grow" id="list"></div>`,
		`(function(){
  var zones=[
    {id:"sh",name:"上海",tag:"A股",tz:"Asia/Shanghai",sessions:[[570,690],[780,900]],code:"CST"},
    {id:"tk",name:"东京",tag:"日经",tz:"Asia/Tokyo",sessions:[[540,690],[750,900]],code:"JST"},
    {id:"ld",name:"伦敦",tag:"富时",tz:"Europe/London",sessions:[[480,990]],code:"GMT"},
    {id:"ny",name:"纽约",tag:"美股",tz:"America/New_York",sessions:[[570,960]],code:"EST"}
  ];
  var active=0;
  function read(tz){
    var parts=new Intl.DateTimeFormat("en-GB",{timeZone:tz,hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false,weekday:"short"}).formatToParts(new Date());
    var o={};parts.forEach(function(p){o[p.type]=p.value});
    return {h:Number(o.hour)%24,m:Number(o.minute),s:Number(o.second),w:o.weekday};
  }
  function statusOf(z,t){
    if(t.w==="Sat"||t.w==="Sun")return {text:"休市",cls:"dot",pill:"pill",pct:0};
    var mins=t.h*60+t.m;
    var first=z.sessions[0][0],last=z.sessions[z.sessions.length-1][1];
    for(var i=0;i<z.sessions.length;i++){
      var s=z.sessions[i];
      if(mins>=s[0]&&mins<s[1]){
        var p=Math.min(100,Math.max(4,Math.round(((mins-first)/(last-first))*100)));
        return {text:"交易中",cls:"dot dot--ok",pill:"pill pill--up",pct:p};
      }
      if(mins<s[0]){
        return {text:i===0?"盘前":"午休",cls:"dot dot--warn",pill:"pill pill--warn",pct:i===0?0:50};
      }
    }
    return {text:"已收盘",cls:"dot",pill:"pill",pct:100};
  }
  function pad(n){return (n<10?"0":"")+n}
  function paint(){
    var hz=zones[active],ht=read(hz.tz),hs=statusOf(hz,ht);
    document.getElementById("hero-time").textContent=pad(ht.h)+":"+pad(ht.m)+":"+pad(ht.s);
    document.getElementById("hero-city").textContent=hz.name+" · "+hz.code;
    var hp=document.getElementById("hero-state");hp.textContent=hs.text;hp.className=hs.pill;
    var list=document.getElementById("list");list.innerHTML="";
    zones.forEach(function(z,i){
      var t=read(z.tz),st=statusOf(z,t);
      var btn=document.createElement("button");
      btn.type="button";btn.className="mitem"+(i===active?" is-on":"");
      btn.innerHTML='<span class="'+st.cls+'"></span><span class="mname">'+z.name+' <em class="mtag">'+z.tag+'</em></span><span class="mbar"><i style="width:'+st.pct+'%"></i></span><span class="mtime num">'+pad(t.h)+":"+pad(t.m)+'</span>';
      btn.addEventListener("click",function(){active=i;paint()});
      list.appendChild(btn);
    });
  }
  paint();setInterval(paint,1000);
})();`,
		`.list{display:flex;flex-direction:column;gap:4px;justify-content:flex-start;min-height:0;overflow-y:auto}
.mitem{display:flex;align-items:center;gap:8px;width:100%;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--ink);font:inherit;padding:5px 8px;cursor:pointer;text-align:left;transition:background 120ms ease,border-color 120ms ease}
.mitem:hover{background:var(--well)}
.mitem.is-on{background:var(--well);border-color:color-mix(in oklab,var(--ac) 35%,transparent)}
.mname{font-size:12px;font-weight:500;width:72px;flex:none;white-space:nowrap}
.mtag{font-style:normal;font-weight:400;font-size:10.5px;color:var(--ink3);margin-left:2px}
.mbar{flex:1;height:4px;border-radius:999px;background:var(--well2);overflow:hidden}
.mbar i{display:block;height:100%;background:var(--ok);border-radius:inherit;transition:width 240ms ease}
.mtime{font-size:12.5px;font-weight:500;width:42px}`,
	);
}

function fxPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">主要汇率 · CNY</h3><div class="tabs" id="tabs"></div></div>
		<div class="row base"><div class="big" id="rate">7.0921</div><span class="pill pill--down" id="delta">-0.12%</span></div>
		<div class="conv">
			<input class="field num" id="amt" type="number" min="0" step="100" value="1000" aria-label="外币金额" style="text-align:left">
			<span class="sub" id="eq">= ¥7,092.10</span>
		</div>
		<table class="tbl" id="rows"></table>`,
		`(function(){
  var D=window.__WIDGET_DATA__||{};
  var pairs=[
    {code:"USD",name:"美元",rate:7.0921,delta:-0.12,pts:[7.12,7.115,7.108,7.112,7.102,7.098,7.092]},
    {code:"EUR",name:"欧元",rate:7.7430,delta:0.08,pts:[7.71,7.72,7.718,7.73,7.735,7.739,7.743]},
    {code:"JPY",name:"100日元",rate:4.7120,delta:-0.05,pts:[4.73,4.725,4.728,4.72,4.718,4.715,4.712]},
    {code:"GBP",name:"英镑",rate:9.0412,delta:0.21,pts:[9.00,9.01,9.008,9.02,9.026,9.035,9.041]}
  ];
  function applyLive(src){
    var r=src&&src.fxRates;if(!r||typeof r!=="object")return;
    pairs.forEach(function(item){
      var v=Number(r[item.code]);
      if(isFinite(v)&&v>0){item.rate=v;item.live=true}
    });
  }
  applyLive(D);
  var active=Math.max(0,Math.min(pairs.length-1,Number(D.active)||0));
  var amtEl=document.getElementById("amt");
  if(D.amt!=null&&isFinite(Number(D.amt)))amtEl.value=String(D.amt);
  function save(){if(window.musepiSaveState)window.musepiSaveState({active:active,amt:Number(amtEl.value)||0})}
  function fmtPct(v){return (v>=0?"+":"−")+Math.abs(v).toFixed(2)+"%"}
  function paint(){
    var p=pairs[active];
    var tabs=document.getElementById("tabs");tabs.innerHTML="";
    pairs.forEach(function(item,i){
      var b=document.createElement("button");b.type="button";
      b.className="tab"+(i===active?" is-on":"");b.textContent=item.code;
      b.addEventListener("click",function(){active=i;save();paint()});
      tabs.appendChild(b);
    });
    document.getElementById("rate").textContent=p.rate.toFixed(4);
    var d=document.getElementById("delta");
    d.textContent=p.live?"实时":fmtPct(p.delta);d.className="pill "+(p.live?"pill--up":(p.delta>=0?"pill--up":"pill--down"));
    var amt=Math.max(0,Number(amtEl.value)||0);
    var scale=p.code==="JPY"?amt/100:amt;
    document.getElementById("eq").textContent="= ¥"+(scale*p.rate).toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2});
    var rows=document.getElementById("rows");rows.innerHTML="";
    pairs.filter(function(_,i){return i!==active}).forEach(function(item){
      var tr=document.createElement("tr");tr.className="is-row";
      tr.innerHTML='<td>'+item.name+' <span class="sub">'+item.code+'</span></td><td class="num">'+item.rate.toFixed(4)+'</td><td class="num '+(item.delta>=0?"up":"down")+'" style="width:62px">'+(item.live?"实时":fmtPct(item.delta))+'</td>';
      tr.addEventListener("click",function(){active=pairs.indexOf(item);save();paint()});
      rows.appendChild(tr);
    });
  }
  var amtTimer=0;
  amtEl.addEventListener("input",function(){paint();clearTimeout(amtTimer);amtTimer=setTimeout(save,280)});
  window.addEventListener("musepi-widget-data",function(){applyLive(window.__WIDGET_DATA__||{});paint()});
  paint();
})();`,
		`.conv{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;background:var(--well);border:1px solid var(--line)}
.conv .field{background:transparent;border:0;padding:0;font-weight:500;font-variant-numeric:tabular-nums;max-width:96px}
.conv .sub{font-size:12px;color:var(--ink);font-weight:500;font-variant-numeric:tabular-nums;margin-left:auto}`,
	);
}

function stocksPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">核心标的盯盘</h3><div class="tabs" id="flt"><button type="button" class="tab is-on" data-f="all">全部</button><button type="button" class="tab" data-f="up">上涨</button><button type="button" class="tab" data-f="down">回调</button></div></div>
		<table class="tbl grow" id="rows"></table>
		<div class="row detail" id="detail"><span class="sub">点击任意一行查看区间与成交</span><span class="sub">示例行情</span></div>`,
		`(function(){
  var items=[
    {name:"贵州茅台",code:"600519",price:1682.40,delta:0.85,range:"1,664 – 1,688",vol:"31.2亿"},
    {name:"宁德时代",code:"300750",price:254.10,delta:2.14,range:"248 – 256",vol:"64.8亿"},
    {name:"比亚迪",code:"002594",price:268.66,delta:0.66,range:"265 – 271",vol:"42.5亿"},
    {name:"中芯国际",code:"688981",price:96.30,delta:3.50,range:"92.8 – 97.4",vol:"58.1亿"},
    {name:"招商银行",code:"600036",price:42.18,delta:-0.44,range:"42.0 – 42.6",vol:"21.4亿"}
  ];
  var filter="all",sel="600519";
  function paint(){
    Array.prototype.forEach.call(document.querySelectorAll("#flt .tab"),function(b){
      b.classList.toggle("is-on",b.getAttribute("data-f")===filter);
    });
    var visible=items.filter(function(r){return filter==="all"||(filter==="up"?r.delta>=0:r.delta<0)});
    var body=document.getElementById("rows");body.innerHTML="";
    visible.forEach(function(r){
      var tr=document.createElement("tr");tr.className="is-row"+(r.code===sel?" is-on":"");
      var sign=r.delta>=0?"+":"−";
      tr.innerHTML='<td><span style="font-weight:500">'+r.name+'</span> <span class="sub">'+r.code+'</span></td><td class="num">'+r.price.toFixed(2)+'</td><td class="num" style="width:66px"><span class="pill '+(r.delta>=0?"pill--up":"pill--down")+'">'+sign+Math.abs(r.delta).toFixed(2)+'%</span></td>';
      tr.addEventListener("click",function(){sel=r.code;paint()});
      body.appendChild(tr);
    });
    var chosen=items.find(function(r){return r.code===sel})||visible[0];
    if(chosen){
      document.getElementById("detail").innerHTML='<span class="sub">'+chosen.name+' · 振幅 '+chosen.range+'</span><span class="sub num">成交 '+chosen.vol+'</span>';
    }
  }
  Array.prototype.forEach.call(document.querySelectorAll("#flt .tab"),function(b){
    b.addEventListener("click",function(){filter=b.getAttribute("data-f")||"all";paint()});
  });
  paint();
})();`,
		`.detail{padding-top:6px;border-top:1px solid var(--line);flex:none}`,
	);
}

function hs300Page(): string {
	return seedPage(
		`<div class="head">
			<div><h3 class="label">沪深 300 指数</h3><div class="row base" style="justify-content:flex-start;gap:10px;margin-top:2px"><div class="big" id="val">3,941.00</div><span class="pill pill--up" id="delta">+1.02%</span></div></div>
			<div class="tabs" id="tabs"><button type="button" class="tab is-on" data-r="1D">1 日</button><button type="button" class="tab" data-r="1W">1 周</button><button type="button" class="tab" data-r="1M">1 月</button><button type="button" class="tab" data-r="3M">3 月</button></div>
		</div>
		<div class="chart-box grow" id="chart-box">
			<div class="y-ticks" id="y-ticks"></div>
			<svg id="svg" viewBox="0 0 680 200" preserveAspectRatio="none">
				<defs><linearGradient id="hsfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--ac)" stop-opacity="0.28"/><stop offset="100%" stop-color="var(--ac)" stop-opacity="0.01"/></linearGradient></defs>
				<g id="grid"></g>
				<polygon id="area" fill="url(#hsfill)" points=""></polygon>
				<polyline id="line" fill="none" stroke="var(--ac)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points=""></polyline>
				<line id="cx" x1="0" x2="0" y1="8" y2="184" stroke="var(--ink3)" stroke-dasharray="3 3" opacity="0"></line>
				<circle id="dot" r="4" fill="var(--ac)" stroke="var(--bg-raised,#1f2128)" stroke-width="2" opacity="0"></circle>
			</svg>
			<div class="tip" id="tip" hidden></div>
		</div>
		<div class="kpis" id="kpis"></div>`,
		`(function(){
  var D=window.__WIDGET_DATA__||{};
  var series=D.series||{};
  var stats=D.stats||{};
  var cur="1D",pts=[];
  var box=document.getElementById("chart-box"),svg=document.getElementById("svg"),tip=document.getElementById("tip");
  var cx=document.getElementById("cx"),dot=document.getElementById("dot");
  function draw(){
    var vals=Array.isArray(series[cur])?series[cur]:[];
    if(vals.length<2)return;
    var max=Math.max.apply(null,vals),min=Math.min.apply(null,vals);
    var pad=(max-min)*0.12||1;max+=pad;min-=pad;var span=max-min;
    var grid=document.getElementById("grid");grid.innerHTML="";
    var yt=document.getElementById("y-ticks");yt.innerHTML="";
    for(var g=0;g<4;g++){
      var gy=12+g*56;
      var l=document.createElementNS("http://www.w3.org/2000/svg","line");
      l.setAttribute("x1","0");l.setAttribute("x2","680");l.setAttribute("y1",String(gy));l.setAttribute("y2",String(gy));
      l.setAttribute("stroke","var(--line)");l.setAttribute("stroke-dasharray",g===3?"":"3 4");
      grid.appendChild(l);
      var lbl=document.createElement("span");
      lbl.textContent=(max-(span*g/3)).toFixed(0);
      yt.appendChild(lbl);
    }
    pts=vals.map(function(v,i){
      var x=Math.round((680*i/(vals.length-1))*10)/10;
      var y=Math.round((180-(v-min)/span*164)*10)/10;
      return {x:x,y:y,v:v,i:i};
    });
    var linePts=pts.map(function(p){return p.x+","+p.y}).join(" ");
    document.getElementById("line").setAttribute("points",linePts);
    document.getElementById("area").setAttribute("points","0,188 "+linePts+" 680,188");
    var first=vals[0],last=vals[vals.length-1],pct=(last-first)/first*100;
    document.getElementById("val").textContent=last.toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2});
    var d=document.getElementById("delta");d.textContent=(pct>=0?"+":"−")+Math.abs(pct).toFixed(2)+"%";d.className="pill "+(pct>=0?"pill--up":"pill--down");
    var kpis=document.getElementById("kpis");kpis.innerHTML="";
    (Array.isArray(stats[cur])?stats[cur]:[]).slice(0,4).forEach(function(pair){
      var el=document.createElement("div");el.className="kpi";
      el.innerHTML='<div class="kpi-k">'+pair[0]+'</div><div class="kpi-v">'+pair[1]+'</div>';
      kpis.appendChild(el);
    });
    Array.prototype.forEach.call(document.querySelectorAll("#tabs .tab"),function(b){b.classList.toggle("is-on",b.getAttribute("data-r")===cur)});
    cx.setAttribute("opacity","0");dot.setAttribute("opacity","0");tip.hidden=true;
  }
  box.addEventListener("pointermove",function(e){
    if(!pts.length)return;
    var r=box.getBoundingClientRect();
    var fx=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));
    var idx=Math.round(fx*(pts.length-1));
    var p=pts[idx];
    cx.setAttribute("x1",String(p.x));cx.setAttribute("x2",String(p.x));cx.setAttribute("opacity","1");
    dot.setAttribute("cx",String(p.x));dot.setAttribute("cy",String(p.y));dot.setAttribute("opacity","1");
    var base=pts[0].v,chg=(p.v-base)/base*100;
    tip.hidden=false;
    tip.textContent=p.v.toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2})+" ("+(chg>=0?"+":"−")+Math.abs(chg).toFixed(2)+"%)";
    tip.style.left=Math.min(r.width-132,Math.max(8,fx*r.width-58))+"px";
    tip.style.top="8px";
  });
  box.addEventListener("pointerleave",function(){cx.setAttribute("opacity","0");dot.setAttribute("opacity","0");tip.hidden=true});
  Array.prototype.forEach.call(document.querySelectorAll("#tabs .tab"),function(b){
    b.addEventListener("click",function(){cur=b.getAttribute("data-r")||"1D";draw()});
  });
  draw();
})();`,
		`.chart-box{position:relative;display:flex;flex-direction:column;justify-content:center;border-radius:10px;background:var(--well);border:1px solid color-mix(in oklab,var(--line) 75%,transparent);padding:8px 8px 4px 42px;cursor:crosshair}
.y-ticks{position:absolute;left:8px;top:10px;bottom:10px;display:flex;flex-direction:column;justify-content:space-between;font-size:10px;color:var(--ink3);font-variant-numeric:tabular-nums;pointer-events:none}
.chart-box svg{width:100%;height:100%;display:block}
.tip{position:absolute;padding:3px 8px;border-radius:6px;background:var(--bg-raised,#22252e);border:1px solid var(--line);font-size:11px;font-variant-numeric:tabular-nums;color:var(--ink);pointer-events:none;box-shadow:0 4px 12px rgba(0,0,0,.22)}`,
	);
}

function tempPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">市场温度计</h3><span class="pill pill--up" id="zone">偏暖</span></div>
		<div class="gauge-wrap grow">
			<svg viewBox="0 0 260 155" class="gauge-svg">
				<defs><linearGradient id="tg" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#4f9cf9"/><stop offset="45%" stop-color="#f5a524"/><stop offset="100%" stop-color="#e5484d"/></linearGradient></defs>
				<path d="M24 134 A106 106 0 0 1 236 134" fill="none" stroke="var(--well2)" stroke-width="14" stroke-linecap="round"/>
				<path id="arc" d="M24 134 A106 106 0 0 1 236 134" fill="none" stroke="url(#tg)" stroke-width="14" stroke-linecap="round" stroke-dasharray="333" stroke-dashoffset="106"/>
				<text x="130" y="114" text-anchor="middle" fill="var(--ink)" font-size="40" font-weight="500" id="score" style="font-variant-numeric:tabular-nums">68</text>
				<text x="130" y="136" text-anchor="middle" fill="var(--ink3)" font-size="11.5" id="desc">沪强深弱 · 成交温和放大</text>
			</svg>
		</div>
		<div class="breadth">
			<div class="bbar"><i id="b-up" style="width:62%;background:var(--ok)"></i><i id="b-flat" style="width:12%;background:var(--ink3)"></i><i id="b-down" style="width:26%;background:var(--bad)"></i></div>
			<div class="row sub" id="b-txt"><span>上涨 3,120</span><span>平盘 580</span><span>下跌 1,300</span></div>
		</div>
		<input type="range" id="range" min="0" max="100" value="68" aria-label="模拟市场温度">`,
		`(function(){
  var D=window.__WIDGET_DATA__||{};
  var v=Math.max(0,Math.min(100,Number(D.value)||68));
  var rng=document.getElementById("range"),arc=document.getElementById("arc");
  function meta(s){
    if(s<20)return ["冰点","pill","全面缩量 · 谨慎观望"];
    if(s<40)return ["偏冷","pill","防御占优 · 低位整固"];
    if(s<60)return ["中性","pill pill--warn","多空拉锯 · 结构轮动"];
    if(s<80)return ["偏暖","pill pill--up","沪强深弱 · 成交温和放大"];
    return ["过热","pill pill--down","情绪高亢 · 注意回撤风险"];
  }
  function paint(){
    arc.setAttribute("stroke-dashoffset",String(Math.round(333*(1-v/100))));
    document.getElementById("score").textContent=String(v);
    var m=meta(v);
    var z=document.getElementById("zone");z.textContent=m[0];z.className=m[1];
    document.getElementById("desc").textContent=m[2];
    var up=Math.round(1200+v*28),flat=Math.round(520-Math.abs(v-50)*4),down=5000-up-flat;
    document.getElementById("b-up").style.width=Math.round(up/50)+"%";
    document.getElementById("b-flat").style.width=Math.round(flat/50)+"%";
    document.getElementById("b-down").style.width=Math.round(down/50)+"%";
    document.getElementById("b-txt").innerHTML='<span>上涨 '+up.toLocaleString("zh-CN")+'</span><span>平盘 '+flat+'</span><span>下跌 '+down.toLocaleString("zh-CN")+'</span>';
    rng.value=String(v);
  }
  rng.addEventListener("input",function(){v=Number(rng.value);paint()});
  paint();
})();`,
		`.gauge-wrap{display:flex;align-items:center;justify-content:center}
.gauge-svg{width:100%;max-width:270px;height:auto;display:block}
.breadth{display:flex;flex-direction:column;gap:5px}
.bbar{display:flex;height:7px;border-radius:999px;overflow:hidden;gap:2px}
.bbar i{display:block;height:100%;transition:width 180ms ease}`,
	);
}

function heatwallPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">板块涨跌热力</h3><div class="tabs" id="sort"><button type="button" class="tab is-on" data-s="chg">涨跌幅</button><button type="button" class="tab" data-s="wt">权重</button></div></div>
		<div class="heat grow" id="grid"></div>
		<div class="row sub" id="note"><span>点击板块查看成交占比与估值</span><span>示例数据</span></div>`,
		`(function(){
  var D=window.__WIDGET_DATA__||{};
  var tiles=(Array.isArray(D.tiles)?D.tiles:[]).map(function(t){return {name:t.name,delta:Number(t.delta)||0,wt:Number(t.wt)||10,pe:t.pe||"--"}});
  var sort="chg",sel="";
  function paint(){
    Array.prototype.forEach.call(document.querySelectorAll("#sort .tab"),function(b){b.classList.toggle("is-on",b.getAttribute("data-s")===sort)});
    var list=tiles.slice().sort(function(a,b){return sort==="chg"?b.delta-a.delta:b.wt-a.wt});
    var g=document.getElementById("grid");g.innerHTML="";
    list.forEach(function(t){
      var b=document.createElement("button");b.type="button";b.className="htile"+(t.name===sel?" is-on":"");
      var c=t.delta>0?"var(--ok)":t.delta<0?"var(--bad)":"var(--ink3)";
      var w=t.delta===0?8:12+Math.min(30,Math.abs(t.delta)*9);
      b.style.background="color-mix(in oklab,"+c+" "+w+"%,transparent)";
      b.innerHTML='<span class="hname">'+t.name+'</span><span class="hval num">'+(t.delta>0?"+":t.delta<0?"−":"")+Math.abs(t.delta).toFixed(2)+'%</span><span class="sub">权重 '+t.wt+'%</span>';
      b.addEventListener("click",function(){sel=sel===t.name?"":t.name;paint()});
      g.appendChild(b);
    });
    var active=tiles.find(function(t){return t.name===sel});
    document.getElementById("note").innerHTML=active?'<span style="color:var(--ink)">'+active.name+' · 权重 '+active.wt+'% · PE '+active.pe+'</span><span class="'+(active.delta>=0?"up":"down")+'">'+(active.delta>=0?"+":"−")+Math.abs(active.delta).toFixed(2)+'%</span>':'<span>点击板块查看成交占比与估值</span><span>示例数据</span>';
  }
  Array.prototype.forEach.call(document.querySelectorAll("#sort .tab"),function(b){b.addEventListener("click",function(){sort=b.getAttribute("data-s")||"chg";paint()})});
  paint();
})();`,
		`.heat{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.htile{display:flex;flex-direction:column;justify-content:space-between;gap:4px;padding:9px 10px;border:1px solid color-mix(in oklab,var(--line) 80%,transparent);border-radius:10px;color:var(--ink);font:inherit;text-align:left;cursor:pointer;transition:transform 120ms ease,border-color 120ms ease}
.htile:hover{transform:translateY(-1px);border-color:color-mix(in oklab,var(--ink) 26%,transparent)}
.htile.is-on{box-shadow:inset 0 0 0 1.5px var(--ac)}
.hname{font-size:12px;font-weight:500}
.hval{font-size:15px;font-weight:500;text-align:left}`,
	);
}

function portfolioPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">资产配置与收益</h3><div class="tabs" id="tabs"><button type="button" class="tab is-on" data-r="1D">日</button><button type="button" class="tab" data-r="1W">周</button><button type="button" class="tab" data-r="1M">月</button></div></div>
		<div class="pgrid grow">
			<div class="donut-box">
				<svg viewBox="0 0 140 140" class="donut-svg">
					<circle cx="70" cy="70" r="52" fill="none" stroke="var(--well2)" stroke-width="16"></circle>
					<circle cx="70" cy="70" r="52" fill="none" stroke="#4f9cf9" stroke-width="16" stroke-dasharray="157 327" stroke-dashoffset="0" transform="rotate(-90 70 70)"></circle>
					<circle cx="70" cy="70" r="52" fill="none" stroke="#30a46c" stroke-width="16" stroke-dasharray="85 327" stroke-dashoffset="-157" transform="rotate(-90 70 70)"></circle>
					<circle cx="70" cy="70" r="52" fill="none" stroke="#f5a524" stroke-width="16" stroke-dasharray="49 327" stroke-dashoffset="-242" transform="rotate(-90 70 70)"></circle>
					<circle cx="70" cy="70" r="52" fill="none" stroke="var(--ac)" stroke-width="16" stroke-dasharray="36 327" stroke-dashoffset="-291" transform="rotate(-90 70 70)"></circle>
					<text x="70" y="66" text-anchor="middle" fill="var(--ink)" font-size="18" font-weight="500" id="ret">+1.82%</text>
					<text x="70" y="84" text-anchor="middle" fill="var(--ink3)" font-size="10.5" id="ret-lbl">今日收益</text>
				</svg>
			</div>
			<div class="pcol">
				<div class="legend">
					<div class="lrow"><span class="dot" style="background:#4f9cf9"></span><span>权益资产</span><span class="num">48%</span></div>
					<div class="lrow"><span class="dot" style="background:#30a46c"></span><span>国债 / 固收</span><span class="num">26%</span></div>
					<div class="lrow"><span class="dot" style="background:#f5a524"></span><span>现金管理</span><span class="num">15%</span></div>
					<div class="lrow"><span class="dot" style="background:var(--ac)"></span><span>黄金对冲</span><span class="num">11%</span></div>
				</div>
				<svg viewBox="0 0 260 64" preserveAspectRatio="none" class="pspark"><polyline id="pline" fill="none" stroke="var(--ok)" stroke-width="2" stroke-linejoin="round" points=""/></svg>
				<div class="row sub"><span id="sharpe">夏普 1.64</span><span id="dd">最大回撤 −2.8%</span></div>
			</div>
		</div>`,
		`(function(){
  var data={
    "1D":{ret:"+1.82%",lbl:"今日收益",pts:[0.4,0.6,0.55,0.9,0.85,1.15,1.08,1.42,1.62,1.82],s:"夏普 1.64",dd:"波动 0.42%"},
    "1W":{ret:"+2.46%",lbl:"本周收益",pts:[0.2,0.5,0.4,0.9,1.1,1.3,1.2,1.8,2.1,2.46],s:"夏普 1.78",dd:"最大回撤 −0.9%"},
    "1M":{ret:"+4.92%",lbl:"本月收益",pts:[0.1,0.7,0.4,1.2,1.8,1.5,2.6,3.4,4.2,4.92],s:"夏普 1.85",dd:"最大回撤 −2.8%"}
  };
  var cur="1D";
  function paint(){
    var d=data[cur];
    document.getElementById("ret").textContent=d.ret;
    document.getElementById("ret-lbl").textContent=d.lbl;
    document.getElementById("sharpe").textContent=d.s;
    document.getElementById("dd").textContent=d.dd;
    var vals=d.pts,max=Math.max.apply(null,vals),min=Math.min.apply(null,vals),span=max-min||1;
    var pts=vals.map(function(v,i){return (i*260/(vals.length-1)).toFixed(1)+","+(56-(v-min)/span*46).toFixed(1)}).join(" ");
    document.getElementById("pline").setAttribute("points",pts);
    Array.prototype.forEach.call(document.querySelectorAll("#tabs .tab"),function(b){b.classList.toggle("is-on",b.getAttribute("data-r")===cur)});
  }
  Array.prototype.forEach.call(document.querySelectorAll("#tabs .tab"),function(b){b.addEventListener("click",function(){cur=b.getAttribute("data-r")||"1D";paint()})});
  paint();
})();`,
		`.pgrid{display:grid;grid-template-columns:148px 1fr;gap:14px;align-items:center}
.donut-box{display:flex;align-items:center;justify-content:center}
.donut-svg{width:140px;height:140px;display:block}
.pcol{display:flex;flex-direction:column;gap:10px;min-width:0}
.legend{display:flex;flex-direction:column;gap:5px;font-size:12px}
.lrow{display:grid;grid-template-columns:10px 1fr auto;align-items:center;gap:6px}
.pspark{width:100%;height:56px;display:block;border-radius:8px;background:var(--well);padding:4px 0}`,
	);
}

// ── 2. Personal workbench faces ─────────────────────────────────────────────

function todayPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">今日待办</h3><span class="pill pill--ac" id="count">2 / 5</span></div>
		<div class="bar"><i id="prog" style="width:40%"></i></div>
		<div class="tabs" id="flt" style="align-self:flex-start"><button type="button" class="tab is-on" data-f="all">全部</button><button type="button" class="tab" data-f="hi">高优</button><button type="button" class="tab" data-f="open">未完成</button></div>
		<ul class="todo grow" id="list"></ul>
		<div class="actions"><input class="field" id="draft" placeholder="添加一项待办，按回车…" aria-label="新增待办"><button type="button" class="btn btn--primary" id="add">添加</button><button type="button" class="btn btn--ghost" id="clear">清理已完成</button></div>`,
		`(function(){
  var D=window.__WIDGET_DATA__||{};
  var items=(Array.isArray(D.items)?D.items:[]).map(function(it,i){return {id:i+1,text:String(it.text||it),done:!!it.done,hi:!!it.hi}});
  var seq=items.length+1,flt="all";
  var list=document.getElementById("list"),draft=document.getElementById("draft");
  function save(){if(window.musepiSaveState)window.musepiSaveState({items:items.map(function(x){return {text:x.text,done:x.done,hi:x.hi}})})}
  function paint(){
    var doneCount=items.filter(function(x){return x.done}).length;
    document.getElementById("count").textContent=doneCount+" / "+items.length;
    document.getElementById("prog").style.width=(items.length?Math.round(doneCount/items.length*100):0)+"%";
    Array.prototype.forEach.call(document.querySelectorAll("#flt .tab"),function(b){b.classList.toggle("is-on",b.getAttribute("data-f")===flt)});
    var vis=items.filter(function(x){return flt==="all"||(flt==="hi"?x.hi:!x.done)});
    list.innerHTML="";
    vis.forEach(function(it){
      var li=document.createElement("li");li.className="trow"+(it.done?" done":"");
      var cb=document.createElement("button");cb.type="button";cb.className="tcb";cb.textContent=it.done?"✓":"";
      cb.addEventListener("click",function(){it.done=!it.done;save();paint()});
      var tx=document.createElement("span");tx.className="ttx";tx.textContent=it.text;
      li.appendChild(cb);
      if(it.hi){var dot=document.createElement("span");dot.className="dot dot--warn";dot.title="高优";li.appendChild(dot)}
      li.appendChild(tx);
      var del=document.createElement("button");del.type="button";del.className="tdel";del.textContent="×";del.setAttribute("aria-label","移除");
      del.addEventListener("click",function(){items=items.filter(function(x){return x.id!==it.id});save();paint()});
      li.appendChild(del);
      list.appendChild(li);
    });
  }
  function add(){var v=(draft.value||"").trim();if(!v)return;items.unshift({id:++seq,text:v,done:false,hi:flt==="hi"});draft.value="";save();paint()}
  document.getElementById("add").addEventListener("click",add);
  draft.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();add()}});
  document.getElementById("clear").addEventListener("click",function(){items=items.filter(function(x){return !x.done});save();paint()});
  Array.prototype.forEach.call(document.querySelectorAll("#flt .tab"),function(b){b.addEventListener("click",function(){flt=b.getAttribute("data-f")||"all";paint()})});
  paint();
})();`,
		`.todo{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;overflow:hidden}
.trow{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;background:var(--well);transition:background 120ms ease}
.trow:hover{background:var(--well2)}
.tcb{flex:none;width:16px;height:16px;border-radius:5px;border:1px solid color-mix(in oklab,var(--ink) 28%,transparent);background:transparent;color:transparent;font-size:10px;display:grid;place-items:center;cursor:pointer}
.trow.done .tcb{background:var(--ac);border-color:var(--ac);color:#fff}
.ttx{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.trow.done .ttx{color:var(--ink3);text-decoration:line-through}
.tdel{flex:none;border:0;background:transparent;color:var(--ink3);font-size:14px;line-height:1;padding:0 3px;cursor:pointer;opacity:0;transition:opacity 120ms ease,color 120ms ease}
.trow:hover .tdel{opacity:1}
.tdel:hover{color:var(--bad)}`,
	);
}

function focusPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">专注番茄钟</h3><div class="dots" id="rounds"></div></div>
		<div class="tabs" id="modes" style="align-self:center">
			<button type="button" class="tab is-on" data-m="25">专注 25</button>
			<button type="button" class="tab" data-m="5">短休 5</button>
			<button type="button" class="tab" data-m="15">长休 15</button>
		</div>
		<div class="ring-wrap grow">
			<svg viewBox="0 0 180 180" class="ring-svg">
				<circle cx="90" cy="90" r="76" fill="none" stroke="var(--well2)" stroke-width="8"></circle>
				<circle id="ring" cx="90" cy="90" r="76" fill="none" stroke="var(--ac)" stroke-width="8" stroke-linecap="round" stroke-dasharray="478" stroke-dashoffset="0" transform="rotate(-90 90 90)" style="transition:stroke-dashoffset 280ms linear"></circle>
				<text x="90" y="94" text-anchor="middle" fill="var(--ink)" font-size="38" font-weight="500" id="time" style="font-variant-numeric:tabular-nums">25:00</text>
				<text x="90" y="116" text-anchor="middle" fill="var(--ink3)" font-size="11.5" id="state">准备开始</text>
			</svg>
		</div>
		<div class="actions" style="justify-content:center">
			<button type="button" class="btn btn--primary" id="toggle" style="min-width:86px">开始专注</button>
			<button type="button" class="btn" id="reset">重置</button>
		</div>`,
		`(function(){
  var C=478,mins=25,total=25*60,left=total,running=false,timer=null,done=1;
  function fmt(s){var m=Math.floor(s/60),sec=s%60;return (m<10?"0":"")+m+":"+(sec<10?"0":"")+sec}
  function paint(){
    document.getElementById("time").textContent=fmt(left);
    document.getElementById("ring").setAttribute("stroke-dashoffset",String(Math.round(C*(1-left/total))));
    document.getElementById("state").textContent=running?"进行中 · 保持心流":left===0?"本轮完成":"准备开始";
    document.getElementById("toggle").textContent=running?"暂停":"开始专注";
    var r=document.getElementById("rounds");r.innerHTML="";
    for(var i=0;i<4;i++){var d=document.createElement("span");d.className="dot"+(i<done?" dot--ok":"");r.appendChild(d)}
    Array.prototype.forEach.call(document.querySelectorAll("#modes .tab"),function(b){b.classList.toggle("is-on",Number(b.getAttribute("data-m"))===mins)});
  }
  function stop(){running=false;if(timer){clearInterval(timer);timer=null}paint()}
  document.getElementById("toggle").addEventListener("click",function(){
    if(running){stop();return}
    if(left<=0)left=total;
    running=true;timer=setInterval(function(){left-=1;if(left<=0){left=0;if(mins===25)done=Math.min(4,done+1);stop()}else paint()},1000);paint();
  });
  document.getElementById("reset").addEventListener("click",function(){stop();left=total;paint()});
  Array.prototype.forEach.call(document.querySelectorAll("#modes .tab"),function(b){
    b.addEventListener("click",function(){stop();mins=Number(b.getAttribute("data-m"))||25;total=mins*60;left=total;paint()});
  });
  paint();
})();`,
		`.dots{display:flex;gap:5px;align-items:center}
.ring-wrap{display:flex;align-items:center;justify-content:center}
.ring-svg{width:184px;height:184px;display:block}`,
	);
}

function schedulePage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">今日节奏</h3><span class="sub" id="date">--</span></div>
		<div class="big" id="now">--:--</div>
		<div class="tl grow">
			<div class="ti is-now"><span class="t-time num">09:30</span><span class="t-bar"></span><span class="t-txt">深度开发 · 看板重构</span></div>
			<div class="ti"><span class="t-time num">14:00</span><span class="t-bar"></span><span class="t-txt">评审 · 视效与性能基线</span></div>
			<div class="ti"><span class="t-time num">16:30</span><span class="t-bar"></span><span class="t-txt">整理 · 发布清单与回归</span></div>
		</div>`,
		`(function(){
  function pad(n){return (n<10?"0":"")+n}
  function paint(){
    var d=new Date();
    document.getElementById("now").textContent=pad(d.getHours())+":"+pad(d.getMinutes());
    document.getElementById("date").textContent=d.toLocaleDateString("zh-CN",{month:"short",day:"numeric",weekday:"short"});
  }
  paint();setInterval(paint,15000);
})();`,
		`.tl{display:flex;flex-direction:column;justify-content:flex-end;gap:6px}
.ti{display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--ink2)}
.t-time{width:36px;color:var(--ink3);flex:none}
.t-bar{width:3px;height:14px;border-radius:999px;background:var(--well2);flex:none}
.ti.is-now{color:var(--ink)}
.ti.is-now .t-bar{background:var(--ac)}
.t-txt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`,
	);
}

function notesPage(): string {
	return seedPage(
		`<div class="head"><div class="tabs" id="tabs"><button type="button" class="tab is-on" data-k="0">想法</button><button type="button" class="tab" data-k="1">灵感</button><button type="button" class="tab" data-k="2">备忘</button></div><button type="button" class="btn btn--ghost" id="copy">复制</button></div>
		<textarea class="npad grow" id="pad" aria-label="快速便签"></textarea>
		<div class="row sub"><span id="cnt">0 字</span><span>会话内实时可编辑</span></div>`,
		`(function(){
  var D=window.__WIDGET_DATA__||{};
  var notes=Array.isArray(D.notes)&&D.notes.length===3?D.notes.slice():[
    "将看板首页预览全部替换为零 iframe 纯 DOM 缩略图，首屏零白闪。",
    "深浅两套主题都需要验证卡片阴影层次和文本对比度。",
    "发布前跑一次 check:types 与 gui-probe 亮暗双主题巡检。"
  ];
  var cur=Math.max(0,Math.min(2,Number(D.cur)||0)),pad=document.getElementById("pad"),copy=document.getElementById("copy"),saveTimer=0;
  function save(){if(window.musepiSaveState)window.musepiSaveState({notes:notes.slice(),cur:cur})}
  function paint(){
    pad.value=notes[cur];
    document.getElementById("cnt").textContent=pad.value.length+" 字";
    Array.prototype.forEach.call(document.querySelectorAll("#tabs .tab"),function(b){b.classList.toggle("is-on",Number(b.getAttribute("data-k"))===cur)});
  }
  pad.addEventListener("input",function(){notes[cur]=pad.value;document.getElementById("cnt").textContent=pad.value.length+" 字";clearTimeout(saveTimer);saveTimer=setTimeout(save,300)});
  Array.prototype.forEach.call(document.querySelectorAll("#tabs .tab"),function(b){b.addEventListener("click",function(){cur=Number(b.getAttribute("data-k"))||0;save();paint()})});
  copy.addEventListener("click",function(){
    if(navigator.clipboard)navigator.clipboard.writeText(notes[cur]).catch(function(){});
    copy.textContent="已复制";setTimeout(function(){copy.textContent="复制"},1200);
  });
  paint();
})();`,
		`.npad{width:100%;resize:none;border:1px solid var(--line);border-radius:8px;background:var(--well);color:var(--ink);font:inherit;font-size:12px;line-height:1.5;padding:8px 10px;outline:none}
.npad:focus{border-color:color-mix(in oklab,var(--ac) 50%,transparent)}`,
	);
}

function weeklyPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">本周专注统计</h3><span class="pill pill--up">连续 5 天</span></div>
		<div class="row base"><div class="big" id="total">760 <span class="sub" style="font-size:13px">分钟</span></div><span class="sub" id="detail">日均 108 分钟 · 目标 120 分钟</span></div>
		<div class="bars-wrap grow" id="bars"></div>`,
		`(function(){
  var D=window.__WIDGET_DATA__||{};
  var days=Array.isArray(D.days)?D.days:[];
  var sel=3,target=120;
  function paint(){
    var total=days.reduce(function(s,d){return s+(Number(d.min)||0)},0);
    document.getElementById("total").innerHTML=total+' <span class="sub" style="font-size:13px">分钟</span>';
    var max=Math.max.apply(null,days.map(function(d){return Number(d.min)||0}).concat([target,150]));
    var wrap=document.getElementById("bars");wrap.innerHTML="";
    var line=document.createElement("div");line.className="tline";line.style.bottom=(22+Math.round((target/max)*92))+"px";wrap.appendChild(line);
    days.forEach(function(d,i){
      var b=document.createElement("button");b.type="button";b.className="bcol"+(i===sel?" is-on":"");
      var h=Math.max(6,Math.round((d.min/max)*92));
      b.innerHTML='<span class="bval num">'+d.min+'</span><i style="height:'+h+'px"></i><span class="blbl">'+d.label+'</span>';
      b.addEventListener("click",function(){sel=i;paint()});
      wrap.appendChild(b);
    });
    var chosen=days[sel];
    if(chosen)document.getElementById("detail").textContent="周"+chosen.label+" · "+chosen.min+" 分钟"+(chosen.min>=target?" · 已达标":" · 距目标 "+(target-chosen.min)+" 分钟");
  }
  paint();
})();`,
		`.bars-wrap{position:relative;display:flex;align-items:flex-end;gap:10px;padding:6px 4px 0}
.tline{position:absolute;left:0;right:0;border-top:1px dashed color-mix(in oklab,var(--ac) 48%,transparent);pointer-events:none}
.bcol{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:4px;border:0;background:transparent;color:inherit;font:inherit;padding:0;cursor:pointer}
.bcol i{display:block;width:100%;max-width:44px;border-radius:6px 6px 3px 3px;background:color-mix(in oklab,var(--ac) 34%,transparent);transition:background 140ms ease,height 200ms ease}
.bcol:hover i{background:color-mix(in oklab,var(--ac) 58%,transparent)}
.bcol.is-on i{background:var(--ac)}
.bval{font-size:10.5px;color:var(--ink3)}
.bcol.is-on .bval{color:var(--ink)}
.blbl{font-size:11px;color:var(--ink2)}`,
	);
}

function ambientPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">环境音混音台</h3><button type="button" class="btn btn--primary" id="pwr">开启声音</button></div>
		<div class="mix grow">
			<div class="mrow"><span class="mname">细雨白噪</span><input type="range" id="r1" min="0" max="100" value="48" aria-label="细雨音量"><span class="num sub" id="v1">48%</span></div>
			<div class="mrow"><span class="mname">柔和棕噪</span><input type="range" id="r2" min="0" max="100" value="32" aria-label="棕噪音量"><span class="num sub" id="v2">32%</span></div>
			<div class="mrow"><span class="mname">林间微风</span><input type="range" id="r3" min="0" max="100" value="20" aria-label="微风音量"><span class="num sub" id="v3">20%</span></div>
		</div>
		<div class="row sub"><span id="st">离线 Web Audio 实时合成 · 默认静音</span><span class="pill" id="preset">雨夜专注</span></div>`,
		`(function(){
  var on=false,ctx=null,g1=null,g2=null,g3=null;
  var pwr=document.getElementById("pwr"),st=document.getElementById("st");
  var r1=document.getElementById("r1"),r2=document.getElementById("r2"),r3=document.getElementById("r3");
  function noise(ac,brown){
    var buf=ac.createBuffer(1,ac.sampleRate*2,ac.sampleRate),data=buf.getChannelData(0),last=0;
    for(var i=0;i<data.length;i++){var w=Math.random()*2-1;if(brown){last=(last+0.02*w)/1.02;data[i]=last*3.4}else{data[i]=w*0.5}}
    var s=ac.createBufferSource();s.buffer=buf;s.loop=true;return s;
  }
  function apply(){
    document.getElementById("v1").textContent=r1.value+"%";
    document.getElementById("v2").textContent=r2.value+"%";
    document.getElementById("v3").textContent=r3.value+"%";
    if(!ctx)return;
    g1.gain.value=(Number(r1.value)/100)*0.16;
    g2.gain.value=(Number(r2.value)/100)*0.22;
    g3.gain.value=(Number(r3.value)/100)*0.12;
  }
  pwr.addEventListener("click",function(){
    if(!on){
      if(!ctx){
        var AC=window.AudioContext||window.webkitAudioContext;
        if(!AC){st.textContent="当前环境不支持 Web Audio";return}
        ctx=new AC();
        var s1=noise(ctx,false),f1=ctx.createBiquadFilter();f1.type="bandpass";f1.frequency.value=1400;g1=ctx.createGain();s1.connect(f1);f1.connect(g1);g1.connect(ctx.destination);s1.start();
        var s2=noise(ctx,true),g2node=ctx.createGain();g2=g2node;s2.connect(g2);g2.connect(ctx.destination);s2.start();
        var s3=noise(ctx,false),f3=ctx.createBiquadFilter();f3.type="lowpass";f3.frequency.value=520;g3=ctx.createGain();s3.connect(f3);f3.connect(g3);g3.connect(ctx.destination);s3.start();
      }
      ctx.resume().catch(function(){});
      on=true;apply();pwr.textContent="静音";pwr.classList.add("is-on");st.textContent="正在播放本地合成环境音";
    }else{
      if(ctx)ctx.suspend().catch(function(){});
      on=false;pwr.textContent="开启声音";pwr.classList.remove("is-on");st.textContent="已静音";
    }
  });
  [r1,r2,r3].forEach(function(el){el.addEventListener("input",apply)});
  apply();
})();`,
		`.mix{display:flex;flex-direction:column;justify-content:center;gap:14px}
.mrow{display:grid;grid-template-columns:64px 1fr 38px;align-items:center;gap:10px}
.mname{font-size:12px;color:var(--ink)}`,
	);
}

// ── 3. Engineering pulse faces ──────────────────────────────────────────────

function sprintPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">冲刺进度 · S14</h3><span class="pill pill--ac">剩余 4 天</span></div>
		<div class="row base"><div class="big">78%</div><span class="sub">28 / 36 故事点完成</span></div>
		<div class="bar" style="height:8px"><i style="width:78%;background:var(--ok)"></i></div>
		<div class="skpis grow">
			<div class="kpi"><div class="kpi-k">已完成</div><div class="kpi-v up">19 项</div></div>
			<div class="kpi"><div class="kpi-k">进行中</div><div class="kpi-v warn">6 项</div></div>
			<div class="kpi"><div class="kpi-k">待处理</div><div class="kpi-v">3 项</div></div>
		</div>`,
		`/* static interactive-ready KPI card */`,
		`.skpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;align-items:end}
.skpis .kpi{padding:10px 10px}`,
	);
}

function reviewsPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">审查队列</h3><div class="tabs" id="flt"><button type="button" class="tab is-on" data-s="all">全部</button><button type="button" class="tab" data-s="open">待审</button><button type="button" class="tab" data-s="ok">已过</button></div></div>
		<div class="prs grow" id="list"></div>`,
		`(function(){
  var prs=[
    {id:"#412",title:"AdaptiveChunkGrid 窗口化",st:"ok",lbl:"已通过"},
    {id:"#415",title:"看板零 iframe 预览渲染",st:"open",lbl:"待审查"},
    {id:"#418",title:"顶栏最大化 portal 修复",st:"ok",lbl:"已通过"},
    {id:"#421",title:"会话切换防抖与动画收敛",st:"open",lbl:"待审查"}
  ];
  var f="all";
  function paint(){
    Array.prototype.forEach.call(document.querySelectorAll("#flt .tab"),function(b){b.classList.toggle("is-on",b.getAttribute("data-s")===f)});
    var list=document.getElementById("list");list.innerHTML="";
    prs.filter(function(p){return f==="all"||p.st===f}).forEach(function(p){
      var d=document.createElement("div");d.className="prow";
      d.innerHTML='<span class="sub num" style="width:36px;text-align:left">'+p.id+'</span><span class="ptitle">'+p.title+'</span><span class="pill '+(p.st==="ok"?"pill--up":"pill--warn")+'">'+p.lbl+'</span>';
      list.appendChild(d);
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll("#flt .tab"),function(b){b.addEventListener("click",function(){f=b.getAttribute("data-s")||"all";paint()})});
  paint();
})();`,
		`.prs{display:flex;flex-direction:column;gap:5px;justify-content:center}
.prow{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;background:var(--well)}
.ptitle{flex:1;min-width:0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`,
	);
}

function ciPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">CI 构建健康度</h3><span class="pill pill--up">92.9% 通过</span></div>
		<div class="row base"><div class="big">4m 18s</div><span class="sub">中位耗时 · P95 6m 42s</span></div>
		<div class="cibars grow" id="bars"></div>
		<div class="row sub" id="tip">最近 14 次流水线 · 悬停查看耗时</div>`,
		`(function(){
  var runs=[
    ["ok",4.1],["ok",3.9],["ok",4.5],["warn",5.8],["ok",4.0],["ok",4.3],["bad",2.4],
    ["ok",4.2],["ok",3.8],["ok",4.1],["ok",4.6],["ok",3.7],["ok",4.0],["ok",4.3]
  ];
  var el=document.getElementById("bars"),tip=document.getElementById("tip");
  runs.forEach(function(r,i){
    var b=document.createElement("button");b.type="button";b.className="cibar cibar--"+r[0];
    b.style.height=Math.max(18,Math.round(r[1]/6.5*100))+"%";
    b.addEventListener("pointerenter",function(){tip.textContent="Run #"+(280+i)+" · "+(r[0]==="ok"?"通过":r[0]==="warn"?"偏慢":"失败")+" · "+r[1].toFixed(1)+"m"});
    el.appendChild(b);
  });
})();`,
		`.cibars{display:flex;align-items:flex-end;gap:5px;padding-top:6px}
.cibar{flex:1;border:0;border-radius:4px 4px 2px 2px;cursor:pointer;background:var(--ok);opacity:.82;transition:opacity 120ms ease,transform 120ms ease}
.cibar:hover{opacity:1;transform:translateY(-2px)}
.cibar--warn{background:var(--warn)}
.cibar--bad{background:var(--bad)}`,
	);
}

function commitsPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">近 12 周提交热力</h3><div class="row" style="gap:10px"><span class="sub" id="tip">悬停格点查看次数</span><span class="pill pill--up">共 348 次提交</span></div></div>
		<div class="hmap grow" id="map"></div>
		<div class="row sub"><span>12 周前</span><div class="leg"><span>少</span><i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i><span>多</span></div><span>本周</span></div>`,
		`(function(){
  var map=document.getElementById("map"),tip=document.getElementById("tip");
  var seed=17;function rnd(){seed=(seed*16807)%2147483647;return (seed-1)/2147483646}
  for(var c=0;c<12;c++){
    for(var r=0;r<7;r++){
      var v=Math.floor(rnd()*rnd()*11);
      var lv=v===0?0:v<2?1:v<4?2:v<7?3:4;
      var cell=document.createElement("div");cell.className="hcell l"+lv;
      (function(wk,day,cnt){
        cell.addEventListener("pointerenter",function(){tip.textContent="第 "+(wk+1)+" 周 · 周"+["一","二","三","四","五","六","日"][day]+" · "+cnt+" 次提交"});
      })(c,r,v);
      map.appendChild(cell);
    }
  }
})();`,
		`.hmap{display:grid;grid-auto-flow:column;grid-template-columns:repeat(12,1fr);grid-template-rows:repeat(7,1fr);gap:5px;padding:4px 0}
.hcell{border-radius:4px;cursor:default;transition:transform 100ms ease}
.hcell:hover{transform:scale(1.12);box-shadow:inset 0 0 0 1px var(--ink)}
.l0{background:var(--well)}
.l1{background:color-mix(in oklab,var(--ok) 22%,transparent)}
.l2{background:color-mix(in oklab,var(--ok) 44%,transparent)}
.l3{background:color-mix(in oklab,var(--ok) 68%,transparent)}
.l4{background:color-mix(in oklab,var(--ok) 92%,transparent)}
.leg{display:inline-flex;align-items:center;gap:3px}
.leg i{width:9px;height:9px;border-radius:2px;display:inline-block}`,
	);
}

function latencyPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">接口延迟分布</h3><div class="tabs" id="env"><button type="button" class="tab is-on" data-e="prod">Prod</button><button type="button" class="tab" data-e="stg">Staging</button></div></div>
		<div class="row base"><div class="big" id="p50">42<span class="sub" style="font-size:13px"> ms</span></div><span class="pill" id="p95">P95 · 118 ms</span></div>
		<svg viewBox="0 0 320 112" preserveAspectRatio="none" class="grow" style="width:100%;display:block;border-radius:8px;background:var(--well);padding:4px 0">
			<line x1="0" x2="320" y1="28" y2="28" stroke="var(--line)" stroke-dasharray="3 3"/>
			<line x1="0" x2="320" y1="68" y2="68" stroke="var(--line)" stroke-dasharray="3 3"/>
			<polyline id="lp95" fill="none" stroke="#f5a524" stroke-width="2" stroke-linejoin="round" points=""/>
			<polyline id="lp50" fill="none" stroke="#4f9cf9" stroke-width="2" stroke-linejoin="round" points=""/>
		</svg>
		<div class="row sub"><span><i class="dot" style="background:#4f9cf9;display:inline-block;margin-right:4px"></i>P50</span><span><i class="dot" style="background:#f5a524;display:inline-block;margin-right:4px"></i>P95</span></div>`,
		`(function(){
  var data={
    prod:{p50:42,p95:118,a:[38,44,41,39,46,43,40,42],b:[112,126,118,108,134,122,115,118]},
    stg:{p50:68,p95:174,a:[60,72,66,74,64,70,69,68],b:[158,192,168,184,162,178,170,174]}
  };
  var env="prod";
  function paint(){
    var d=data[env];
    document.getElementById("p50").innerHTML=d.p50+'<span class="sub" style="font-size:13px"> ms</span>';
    document.getElementById("p95").textContent="P95 · "+d.p95+" ms";
    var map=function(arr){return arr.map(function(v,i){return (i*320/(arr.length-1)).toFixed(1)+","+(102-v/210*90).toFixed(1)}).join(" ")};
    document.getElementById("lp50").setAttribute("points",map(d.a));
    document.getElementById("lp95").setAttribute("points",map(d.b));
    Array.prototype.forEach.call(document.querySelectorAll("#env .tab"),function(b){b.classList.toggle("is-on",b.getAttribute("data-e")===env)});
  }
  Array.prototype.forEach.call(document.querySelectorAll("#env .tab"),function(b){b.addEventListener("click",function(){env=b.getAttribute("data-e")||"prod";paint()})});
  paint();
})();`,
	);
}

function releasePage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">发布流水线 · v0.9.4</h3><span class="pill pill--ac" id="pct">3 / 5 阶段</span></div>
		<div class="steps grow" id="steps"></div>
		<div class="row sub"><span>点击任意阶段切换进度</span><span>所有门禁均离线演示</span></div>`,
		`(function(){
  var D=window.__WIDGET_DATA__||{};
  var stages=["代码冻结","回归测试","灰度发布","监控观察","全量完成"],done=typeof D.done==="number"?Math.max(0,Math.min(stages.length-1,D.done)):2;
  function paint(){
    document.getElementById("pct").textContent=(done+1)+" / "+stages.length+" 阶段";
    var el=document.getElementById("steps");el.innerHTML="";
    stages.forEach(function(name,i){
      var b=document.createElement("button");b.type="button";
      b.className="st"+(i<done?" is-done":i===done?" is-now":"");
      b.innerHTML='<span class="snum num">'+(i<done?"✓":i+1)+'</span><span class="sname">'+name+'</span>';
      b.addEventListener("click",function(){done=i;if(window.musepiSaveState)window.musepiSaveState({done:done});paint()});
      el.appendChild(b);
    });
  }
  paint();
})();`,
		`.steps{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;align-items:center}
.st{display:flex;align-items:center;gap:8px;padding:12px 14px;border-radius:10px;border:1px solid var(--line);background:var(--well);color:var(--ink2);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;transition:background 140ms ease,border-color 140ms ease}
.st:hover{background:var(--well2)}
.st.is-done{background:color-mix(in oklab,var(--ok) 12%,transparent);border-color:color-mix(in oklab,var(--ok) 32%,transparent);color:var(--ink)}
.st.is-now{background:color-mix(in oklab,var(--ac) 16%,transparent);border-color:color-mix(in oklab,var(--ac) 45%,transparent);color:var(--ink)}
.snum{width:22px;height:22px;border-radius:999px;display:grid;place-items:center;background:var(--well2);font-size:11.5px;flex:none}
.st.is-done .snum{background:var(--ok);color:#fff}
.st.is-now .snum{background:var(--ac);color:#fff}`,
	);
}

// ── 4. Life & inspiration faces ─────────────────────────────────────────────

function habitsPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">饮水与习惯</h3><span class="pill pill--ac" id="wpct">1,250 / 2,000 ml</span></div>
		<div class="row" style="gap:10px">
			<div class="bar grow" style="height:10px"><i id="wbar" style="width:62%;background:var(--info)"></i></div>
			<button type="button" class="btn btn--primary" id="drink">+250ml</button>
		</div>
		<div class="hlist grow" id="hlist"></div>`,
		`(function(){
  var D=window.__WIDGET_DATA__||{};
  var ml=typeof D.ml==="number"&&isFinite(D.ml)?D.ml:1250,goal=2000;
  var habits=Array.isArray(D.habits)?D.habits.map(function(h){return {name:String(h.name||""),done:!!h.done}}):[
    {name:"早间拉伸 10 分钟",done:true},
    {name:"深度阅读 30 分钟",done:true},
    {name:"户外散步 20 分钟",done:false},
    {name:"23:30 前放下手机",done:false}
  ];
  function save(){if(window.musepiSaveState)window.musepiSaveState({ml:ml,habits:habits})}
  function paint(){
    document.getElementById("wpct").textContent=ml.toLocaleString("zh-CN")+" / "+goal.toLocaleString("zh-CN")+" ml";
    document.getElementById("wbar").style.width=Math.min(100,Math.round(ml/goal*100))+"%";
    var el=document.getElementById("hlist");el.innerHTML="";
    habits.forEach(function(h){
      var b=document.createElement("button");b.type="button";b.className="hbtn"+(h.done?" is-done":"");
      var dot=document.createElement("span");dot.className="hdot";dot.textContent=h.done?"✓":"";
      var name=document.createElement("span");name.textContent=h.name;
      b.appendChild(dot);b.appendChild(name);
      b.addEventListener("click",function(){h.done=!h.done;save();paint()});
      el.appendChild(b);
    });
  }
  document.getElementById("drink").addEventListener("click",function(){ml=ml>=goal?250:ml+250;save();paint()});
  paint();
})();`,
		`.hlist{display:flex;flex-direction:column;gap:6px;justify-content:flex-start;min-height:0;overflow-y:auto}
.hbtn{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:10px;background:var(--well);color:var(--ink);font:inherit;font-size:12px;cursor:pointer;text-align:left;transition:background 140ms ease,border-color 140ms ease}
.hbtn:hover{background:var(--well2)}
.hbtn.is-done{border-color:color-mix(in oklab,var(--ok) 35%,transparent);background:color-mix(in oklab,var(--ok) 10%,transparent);color:var(--ink2)}
.hdot{width:16px;height:16px;border-radius:999px;border:1px solid var(--line);display:grid;place-items:center;font-size:10px;flex:none}
.hbtn.is-done .hdot{background:var(--ok);border-color:var(--ok);color:#fff}`,
	);
}

function breathPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">呼吸引导</h3><div class="tabs" id="modes"><button type="button" class="tab is-on" data-m="478">4-7-8</button><button type="button" class="tab" data-m="box">盒式</button></div></div>
		<div class="bstage grow">
			<div class="halo" id="halo"><span class="htxt" id="phase">准备</span></div>
		</div>
		<div class="row"><span class="sub" id="cyc">已完成 0 轮</span><button type="button" class="btn btn--primary" id="btn">开始引导</button></div>`,
		`(function(){
  var patterns={"478":[["吸气",4,1.24],["屏息",7,1.24],["呼气",8,0.82]],"box":[["吸气",4,1.24],["屏息",4,1.24],["呼气",4,0.82],["停顿",4,0.82]]};
  var mode="478",running=false,timer=null,step=0,cycles=0;
  var halo=document.getElementById("halo"),ph=document.getElementById("phase"),btn=document.getElementById("btn");
  function next(){
    var seq=patterns[mode];var s=seq[step%seq.length];
    ph.textContent=s[0]+" · "+s[1]+"s";
    halo.style.transition="transform "+s[1]+"s ease-in-out";
    halo.style.transform="scale("+s[2]+")";
    step+=1;if(step%seq.length===0){cycles+=1;document.getElementById("cyc").textContent="已完成 "+cycles+" 轮"}
    timer=setTimeout(next,s[1]*1000);
  }
  function stop(){running=false;if(timer){clearTimeout(timer);timer=null}halo.style.transition="transform 360ms ease";halo.style.transform="scale(1)";ph.textContent="准备";btn.textContent="开始引导"}
  btn.addEventListener("click",function(){if(running){stop();return}running=true;step=0;btn.textContent="暂停";next()});
  Array.prototype.forEach.call(document.querySelectorAll("#modes .tab"),function(b){
    b.addEventListener("click",function(){stop();mode=b.getAttribute("data-m")||"478";Array.prototype.forEach.call(document.querySelectorAll("#modes .tab"),function(x){x.classList.toggle("is-on",x===b)})});
  });
})();`,
		`.bstage{display:flex;align-items:center;justify-content:center}
.halo{width:108px;height:108px;border-radius:999px;display:grid;place-items:center;background:radial-gradient(circle at 40% 35%,color-mix(in oklab,var(--ac) 34%,transparent),color-mix(in oklab,var(--ac) 10%,transparent) 70%);box-shadow:0 0 0 1px color-mix(in oklab,var(--ac) 34%,transparent),0 0 36px color-mix(in oklab,var(--ac) 18%,transparent)}
.htxt{font-size:13px;font-weight:500;color:var(--ink)}`,
	);
}

function calendarPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label" id="month">日历</h3><span class="pill pill--ac" id="today-pill">今天</span></div>
		<div class="cgrid grow" id="grid"></div>
		<div class="row sub"><span>下一个节点 · 本周末</span><span>距元旦 1 天</span></div>`,
		`(function(){
  var now=new Date(),y=now.getFullYear(),m=now.getMonth(),today=now.getDate();
  document.getElementById("month").textContent=y+" 年 "+(m+1)+" 月";
  document.getElementById("today-pill").textContent=(m+1)+"/"+today;
  var grid=document.getElementById("grid");
  ["一","二","三","四","五","六","日"].forEach(function(w){var d=document.createElement("div");d.className="cday cw";d.textContent=w;grid.appendChild(d)});
  var first=new Date(y,m,1).getDay();first=first===0?6:first-1;
  var total=new Date(y,m+1,0).getDate();
  for(var i=0;i<first;i++){var sp=document.createElement("div");grid.appendChild(sp)}
  for(var day=1;day<=total;day++){
    var c=document.createElement("div");c.className="cday"+(day===today?" is-today":"");c.textContent=String(day);grid.appendChild(c);
  }
})();`,
		`.cgrid{display:grid;grid-template-columns:repeat(7,1fr);gap:3px;align-content:center}
.cday{height:26px;display:grid;place-items:center;border-radius:6px;font-size:11.5px;font-variant-numeric:tabular-nums;color:var(--ink2)}
.cw{color:var(--ink3);font-size:10.5px;height:20px}
.cday.is-today{background:var(--ac);color:#fff;font-weight:500}`,
	);
}

function woodblockPage(): string {
	return seedPage(
		`<div class="head">
			<div><h3 class="label">解压木鱼</h3><div class="sub">轻点木鱼或按空格 · 心绪渐静</div></div>
			<div class="actions"><button type="button" class="btn" id="snd">音效关</button><button type="button" class="btn" id="rst">归零</button></div>
		</div>
		<div class="stage grow" id="stage" tabindex="0" role="button" aria-label="敲击木鱼">
			<div class="ripple" id="rip"></div>
			<svg viewBox="0 0 220 124" class="fish" id="fish">
				<defs>
					<radialGradient id="wg" cx="38%" cy="30%" r="72%"><stop offset="0%" stop-color="#e1a972"/><stop offset="52%" stop-color="#a26638"/><stop offset="100%" stop-color="#5d361b"/></radialGradient>
					<linearGradient id="ml" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#ecc090"/><stop offset="100%" stop-color="#8b542c"/></linearGradient>
				</defs>
				<ellipse cx="98" cy="110" rx="58" ry="7" fill="rgba(0,0,0,.22)"/>
				<g id="body" style="transform-origin:98px 70px;transition:transform 90ms ease-out">
					<path d="M40 74 C40 36, 66 20, 98 20 C130 20, 156 38, 156 72 C156 96, 134 107, 98 107 C62 107, 40 96, 40 74 Z" fill="url(#wg)"/>
					<path d="M60 40 C76 29, 114 27, 132 37" fill="none" stroke="rgba(255,238,214,.28)" stroke-width="3" stroke-linecap="round"/>
					<rect x="65" y="65" width="64" height="13" rx="6.5" fill="#3a200f"/>
					<circle cx="59" cy="71.5" r="3.2" fill="#4f2d15"/>
					<circle cx="135" cy="71.5" r="3.2" fill="#4f2d15"/>
				</g>
				<g id="mallet" style="transform-origin:194px 70px;transition:transform 90ms ease-out">
					<line x1="194" y1="70" x2="148" y2="30" stroke="url(#ml)" stroke-width="6" stroke-linecap="round"/>
					<circle cx="144" cy="27" r="9.5" fill="url(#ml)"/>
					<circle cx="141" cy="24" r="3" fill="rgba(255,244,225,.42)"/>
				</g>
			</svg>
			<div class="floats" id="floats"></div>
		</div>
		<div class="kpis" style="grid-template-columns:repeat(3,minmax(0,1fr))">
			<div class="kpi"><div class="kpi-k">功德</div><div class="kpi-v" id="cnt">0</div></div>
			<div class="kpi"><div class="kpi-k">连敲</div><div class="kpi-v" id="combo">0</div></div>
			<div class="kpi"><div class="kpi-k">心静度</div><div class="kpi-v up" id="calm">0%</div></div>
		</div>`,
		`(function(){
  var D=window.__WIDGET_DATA__||{};
  var cnt=typeof D.cnt==="number"&&isFinite(D.cnt)?Math.max(0,Math.floor(D.cnt)):0,combo=0,last=0,sound=false,ac=null,saveTimer=0;
  function save(){clearTimeout(saveTimer);saveTimer=setTimeout(function(){if(window.musepiSaveState)window.musepiSaveState({cnt:cnt})},250)}
  var stage=document.getElementById("stage"),body=document.getElementById("body"),mallet=document.getElementById("mallet"),rip=document.getElementById("rip"),floats=document.getElementById("floats");
  function tone(){
    if(!sound)return;
    var AC=window.AudioContext||window.webkitAudioContext;if(!AC)return;
    if(!ac)ac=new AC();if(ac.state==="suspended")ac.resume().catch(function(){});
    var o=ac.createOscillator(),g=ac.createGain(),t=ac.currentTime;
    o.type="triangle";o.frequency.setValueAtTime(520+Math.min(180,combo*8),t);o.frequency.exponentialRampToValueAtTime(210,t+0.11);
    g.gain.setValueAtTime(0.24,t);g.gain.exponentialRampToValueAtTime(0.001,t+0.12);
    o.connect(g);g.connect(ac.destination);o.start(t);o.stop(t+0.13);
  }
  function paint(){
    document.getElementById("cnt").textContent=String(cnt);
    document.getElementById("combo").textContent=String(combo);
    document.getElementById("calm").textContent=Math.min(100,cnt*2)+"%";
  }
  function knock(){
    var now=Date.now();combo=now-last<950?combo+1:1;last=now;cnt+=1;paint();save();tone();
    body.style.transform="scale(0.96,0.93)";mallet.style.transform="rotate(-24deg)";
    setTimeout(function(){body.style.transform="scale(1)";mallet.style.transform="rotate(0deg)"},95);
    rip.classList.remove("go");void rip.offsetWidth;rip.classList.add("go");
    var s=document.createElement("span");s.className="f1";s.textContent="功德 +1";s.style.left=(42+Math.random()*16)+"%";
    floats.appendChild(s);setTimeout(function(){if(s.parentNode)s.parentNode.removeChild(s)},700);
  }
  stage.addEventListener("click",knock);
  stage.addEventListener("keydown",function(e){if(e.key===" "||e.key==="Enter"){e.preventDefault();knock()}});
  var snd=document.getElementById("snd");
  snd.addEventListener("click",function(){sound=!sound;snd.textContent=sound?"音效开":"音效关";snd.classList.toggle("is-on",sound)});
  document.getElementById("rst").addEventListener("click",function(){cnt=0;combo=0;paint();if(window.musepiSaveState)window.musepiSaveState({cnt:0})});
  paint();
})();`,
		`.stage{position:relative;display:flex;align-items:center;justify-content:center;cursor:pointer;outline:none;border-radius:12px;background:radial-gradient(60% 70% at 50% 60%,color-mix(in oklab,var(--ac) 12%,transparent),transparent 78%)}
.fish{width:198px;height:112px;display:block;user-select:none}
.ripple{position:absolute;width:118px;height:118px;border-radius:999px;border:1.5px solid color-mix(in oklab,var(--ac) 48%,transparent);opacity:0;pointer-events:none}
.ripple.go{animation:rp .48s ease-out}
@keyframes rp{from{transform:scale(.78);opacity:.85}to{transform:scale(1.65);opacity:0}}
.floats{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.f1{position:absolute;top:24%;font-size:12px;font-weight:500;color:var(--ac);animation:fu .68s ease-out forwards;white-space:nowrap}
@keyframes fu{from{transform:translateY(6px);opacity:1}to{transform:translateY(-28px);opacity:0}}`,
	);
}

function quotesPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label">灵感与今日摘录</h3><div class="tabs" id="cats"><button type="button" class="tab is-on" data-c="all">全部</button><button type="button" class="tab" data-c="设计">设计</button><button type="button" class="tab" data-c="工程">工程</button></div></div>
		<div class="qbox grow">
			<div class="qtext" id="qtext"></div>
			<div class="row"><span class="sub" id="qmeta"></span><span class="pill" id="qcat">设计</span></div>
		</div>
		<div class="row"><span class="sub" id="qidx">1 / 6</span><div class="actions"><button type="button" class="btn" id="copy">复制</button><button type="button" class="btn btn--primary" id="next">下一条</button></div></div>`,
		`(function(){
  var items=[
    {c:"设计",t:"好的界面让人忘记界面的存在，只留清澈的意图与顺手的反馈。",m:"设计手记 · 节选"},
    {c:"工程",t:"先把数据流理成一条直线，再考虑动画和装饰。",m:"系统架构备忘"},
    {c:"设计",t:"克制不是空旷，而是把每一次视觉强调留给真正重要的信号。",m:"排版与层级"},
    {c:"工程",t:"删除一个不必要的渲染层，往往比优化十个循环更立竿见影。",m:"前端性能准则"},
    {c:"设计",t:"圆角应当逐层收敛：内半径等于外半径减去内边距。",m:"几何规范"},
    {c:"工程",t:"所有自动更新都应先证明自己不打断用户正在做的事。",m:"交互稳定性"}
  ];
  var cat="all",idx=0;
  function pool(){return cat==="all"?items:items.filter(function(x){return x.c===cat})}
  function paint(){
    var list=pool();if(idx>=list.length)idx=0;var cur=list[idx];
    document.getElementById("qtext").textContent="“"+cur.t+"”";
    document.getElementById("qmeta").textContent=cur.m;
    document.getElementById("qcat").textContent=cur.c;
    document.getElementById("qidx").textContent=(idx+1)+" / "+list.length;
    Array.prototype.forEach.call(document.querySelectorAll("#cats .tab"),function(b){b.classList.toggle("is-on",b.getAttribute("data-c")===cat)});
  }
  document.getElementById("next").addEventListener("click",function(){idx=(idx+1)%pool().length;paint()});
  var copy=document.getElementById("copy");
  copy.addEventListener("click",function(){
    var cur=pool()[idx];
    if(navigator.clipboard)navigator.clipboard.writeText(cur.t).catch(function(){});
    copy.textContent="已复制";setTimeout(function(){copy.textContent="复制"},1200);
  });
  Array.prototype.forEach.call(document.querySelectorAll("#cats .tab"),function(b){b.addEventListener("click",function(){cat=b.getAttribute("data-c")||"all";idx=0;paint()})});
  paint();
})();`,
		`.qbox{display:flex;flex-direction:column;justify-content:center;gap:10px;padding:12px 16px;border-radius:12px;background:var(--well);border:1px solid color-mix(in oklab,var(--line) 75%,transparent)}
.qtext{font-size:14.5px;line-height:1.6;color:var(--ink);font-weight:400}`,
	);
}

// Legacy fallback minimal metric face (keeps retired "metric" widgets readable).
function metricPage(): string {
	return seedPage(
		`<div class="head"><h3 class="label" id="label">指标</h3><button type="button" class="btn" id="refresh">刷新</button></div>
		<div class="big grow" id="value" style="display:flex;align-items:center">0</div>
		<div class="sub">示例读数</div>`,
		`(function(){var D=window.__WIDGET_DATA__||{};var label=typeof D.label==="string"?D.label:"指标";var value=Number(D.value)||0;var unit=typeof D.unit==="string"?D.unit:"";function p(){document.getElementById("label").textContent=label;document.getElementById("value").textContent=value.toLocaleString("zh-CN",{maximumFractionDigits:1})+unit}document.getElementById("refresh").addEventListener("click",function(){value=Number((value+Math.random()*2-1).toFixed(1));p()});p()})();`,
	);
}

export const SEED_FACES: Record<string, SeedFaceDef> = {
	clock: {
		id: "clock",
		initial: {},
		preview: {
			kind: "clock",
			label: "全球市场时钟",
			value: "09:42",
			sub: "上海 · 交易中",
			rows: [
				{ name: "上海", value: "09:42", tone: "ok" },
				{ name: "纽约", value: "20:42" },
			],
		},
		page: clockPage,
	},
	fx: {
		id: "fx",
		initial: { value: "7.0921", delta: -0.12 },
		preview: {
			kind: "fx",
			label: "主要汇率 · CNY",
			value: "7.0921",
			delta: "−0.12%",
			deltaTone: "down",
			rows: [
				{ name: "EUR", value: "7.7430", tone: "up" },
				{ name: "GBP", value: "9.0412", tone: "up" },
			],
		},
		page: fxPage,
	},
	stocks: {
		id: "stocks",
		initial: {},
		preview: {
			kind: "list",
			label: "核心标的盯盘",
			rows: [
				{ name: "贵州茅台", value: "+0.85%", tone: "up" },
				{ name: "宁德时代", value: "+2.14%", tone: "up" },
				{ name: "中芯国际", value: "+3.50%", tone: "up" },
			],
		},
		page: stocksPage,
	},
	hs300: {
		id: "hs300",
		initial: {
			series: {
				"1D": [3902, 3910, 3906, 3924, 3918, 3936, 3930, 3948, 3942, 3956, 3950, 3964, 3958, 3968, 3962, 3941],
				"1W": [3850, 3862, 3858, 3876, 3870, 3892, 3886, 3904, 3898, 3920, 3914, 3936, 3930, 3950, 3944, 3941],
				"1M": [3700, 3728, 3716, 3750, 3742, 3784, 3770, 3812, 3804, 3846, 3834, 3878, 3866, 3910, 3898, 3941],
				"3M": [3540, 3592, 3568, 3630, 3612, 3684, 3668, 3732, 3718, 3790, 3776, 3842, 3826, 3902, 3890, 3941],
			},
			stats: {
				"1D": [
					["今开", "3,902.10"],
					["最高", "3,968.00"],
					["最低", "3,886.44"],
					["成交额", "4,182 亿"],
				],
				"1W": [
					["周开", "3,850.00"],
					["最高", "3,968.00"],
					["最低", "3,844.20"],
					["成交额", "1.86 万亿"],
				],
				"1M": [
					["月开", "3,700.00"],
					["最高", "3,968.00"],
					["最低", "3,692.10"],
					["成交额", "7.94 万亿"],
				],
				"3M": [
					["季开", "3,540.00"],
					["最高", "3,968.00"],
					["最低", "3,532.00"],
					["成交额", "22.4 万亿"],
				],
			},
		},
		preview: {
			kind: "spark",
			label: "沪深 300",
			value: "3,941.00",
			delta: "+1.02%",
			deltaTone: "up",
			points: [3902, 3910, 3906, 3924, 3918, 3936, 3948, 3956, 3964, 3941],
		},
		page: hs300Page,
	},
	temp: {
		id: "temp",
		initial: { value: 68 },
		preview: { kind: "gauge", label: "市场温度", value: "68", sub: "偏暖", ratio: 0.68 },
		page: tempPage,
	},
	heatwall: {
		id: "heatwall",
		initial: {
			tiles: [
				{ name: "半导体", delta: 3.5, wt: 18, pe: "42.1" },
				{ name: "新能源", delta: 2.14, wt: 16, pe: "24.8" },
				{ name: "白酒", delta: 0.85, wt: 14, pe: "28.3" },
				{ name: "汽车", delta: 0.66, wt: 13, pe: "19.5" },
				{ name: "有色", delta: 1.88, wt: 11, pe: "16.2" },
				{ name: "电力", delta: 0, wt: 9, pe: "18.9" },
				{ name: "保险", delta: -0.22, wt: 9, pe: "9.4" },
				{ name: "银行", delta: -0.44, wt: 10, pe: "6.1" },
			],
		},
		preview: {
			kind: "heat",
			label: "板块热力",
			rows: [
				{ name: "半导体", tone: "up" },
				{ name: "新能源", tone: "up" },
				{ name: "有色", tone: "up" },
				{ name: "银行", tone: "down" },
			],
		},
		page: heatwallPage,
	},
	portfolio: {
		id: "portfolio",
		initial: {},
		preview: { kind: "donut", label: "资产配置", value: "+1.82%", deltaTone: "up", ratio: 0.48 },
		page: portfolioPage,
	},
	today: {
		id: "today",
		initial: {
			items: [
				{ text: "确认看板视觉层级与圆角规范", done: true, hi: true },
				{ text: "完成零 iframe 缩略图预览", done: true, hi: false },
				{ text: "重构并扩充 4 套内置示例看板", done: false, hi: true },
				{ text: "验证亮暗双主题渲染对比度", done: false, hi: false },
				{ text: "整理本轮验证记录并提交", done: false, hi: false },
			],
		},
		preview: {
			kind: "list",
			label: "今日待办",
			value: "2 / 5",
			rows: [
				{ name: "看板视觉层级", done: true },
				{ name: "零 iframe 预览", done: true },
				{ name: "扩充示例看板", done: false },
			],
		},
		page: todayPage,
	},
	focus: {
		id: "focus",
		initial: { focusMin: 25, breakMin: 5, round: 1 },
		preview: { kind: "ring", label: "专注番茄钟", value: "25:00", sub: "准备开始", ratio: 0.72 },
		page: focusPage,
	},
	schedule: {
		id: "schedule",
		initial: {},
		preview: {
			kind: "clock",
			label: "今日节奏",
			value: "09:30",
			sub: "深度开发",
			rows: [{ name: "14:00 评审" }, { name: "16:30 回归" }],
		},
		page: schedulePage,
	},
	notes: {
		id: "notes",
		initial: {},
		preview: { kind: "note", label: "快速便签", sub: "零 iframe 预览与主题验证…" },
		page: notesPage,
	},
	weekly: {
		id: "weekly",
		initial: {
			days: [
				{ label: "一", min: 96 },
				{ label: "二", min: 128 },
				{ label: "三", min: 76 },
				{ label: "四", min: 152 },
				{ label: "五", min: 120 },
				{ label: "六", min: 80 },
				{ label: "日", min: 108 },
			],
		},
		preview: {
			kind: "bars",
			label: "本周专注",
			value: "760m",
			points: [96, 128, 76, 152, 120, 80, 108],
		},
		page: weeklyPage,
	},
	ambient: {
		id: "ambient",
		initial: {},
		preview: { kind: "wave", label: "环境音混音", sub: "细雨 · 棕噪 · 微风" },
		page: ambientPage,
	},
	sprint: {
		id: "sprint",
		initial: {},
		preview: { kind: "kpi", label: "冲刺进度 · S14", value: "78%", sub: "剩余 4 天", ratio: 0.78 },
		page: sprintPage,
	},
	reviews: {
		id: "reviews",
		initial: {},
		preview: {
			kind: "list",
			label: "审查队列",
			rows: [
				{ name: "#412 ChunkGrid", value: "通过", tone: "ok" },
				{ name: "#415 零 iframe", value: "待审", tone: "warn" },
				{ name: "#418 最大化修复", value: "通过", tone: "ok" },
			],
		},
		page: reviewsPage,
	},
	ci: {
		id: "ci",
		initial: {},
		preview: {
			kind: "bars",
			label: "CI 健康度",
			value: "92.9%",
			deltaTone: "up",
			points: [62, 58, 74, 88, 60, 68, 36, 65, 56, 72],
		},
		page: ciPage,
	},
	commits: {
		id: "commits",
		initial: {},
		preview: { kind: "heatmap", label: "提交热力", value: "348" },
		page: commitsPage,
	},
	latency: {
		id: "latency",
		initial: {},
		preview: {
			kind: "spark",
			label: "接口延迟",
			value: "42 ms",
			delta: "P95 118ms",
			deltaTone: "neutral",
			points: [38, 44, 41, 39, 46, 43, 40, 42],
		},
		page: latencyPage,
	},
	release: {
		id: "release",
		initial: {},
		preview: { kind: "steps", label: "发布流水线", value: "3 / 5", ratio: 0.6 },
		page: releasePage,
	},
	habits: {
		id: "habits",
		initial: {},
		preview: { kind: "kpi", label: "饮水与习惯", value: "1,250ml", sub: "2 / 4 打卡", ratio: 0.62 },
		page: habitsPage,
	},
	breath: {
		id: "breath",
		initial: {},
		preview: { kind: "ring", label: "呼吸引导", value: "4-7-8", sub: "放松节律", ratio: 0.5 },
		page: breathPage,
	},
	calendar: {
		id: "calendar",
		initial: {},
		preview: { kind: "calendar", label: "日历与倒数", value: "12 月" },
		page: calendarPage,
	},
	woodblock: {
		id: "woodblock",
		initial: {},
		preview: { kind: "woodblock", label: "解压木鱼", value: "功德 +1", sub: "轻点敲击" },
		page: woodblockPage,
	},
	quotes: {
		id: "quotes",
		initial: {},
		preview: { kind: "quote", label: "灵感摘录", sub: "“好的界面让人忘记界面的存在…”" },
		page: quotesPage,
	},
	metric: {
		id: "metric",
		initial: { label: "指标", value: 72, delta: 1.2 },
		preview: { kind: "kpi", label: "指标", value: "72", sub: "示例读数", ratio: 0.72 },
		page: metricPage,
	},
};

/** Retired widget types kept renderable through the upgraded faces. */
export const RETIRED_FACE_BY_TYPE: Record<string, string> = {
	pomodoro: "focus",
	todo: "today",
	clock: "clock",
	metric: "metric",
	ticker: "fx",
	fx: "fx",
	stocks: "stocks",
	kline: "hs300",
	heatwall: "heatwall",
	indextape: "hs300",
	gauge: "temp",
	slider: "temp",
	calc: "fx",
	video: "quotes",
	gallery: "quotes",
	music: "ambient",
	history: "quotes",
};

export const LEGACY_SEED_TITLES: Record<string, string> = {
	今天: "today",
	专注: "focus",
	市场时钟: "clock",
	人民币汇率: "fx",
	A股盯盘: "stocks",
	沪深300: "hs300",
	市场温度: "temp",
	组合日收益: "portfolio",
	涨跌热力: "heatwall",
	指数磁带: "hs300",
	本周专注: "weekly",
	解压木鱼: "woodblock",
};

export const SEED_BOARD_SPECS: SeedBoardSpec[] = [
	{
		id: "finance",
		titleKey: "settings.boardFinanceTitle",
		subtitleKey: "settings.boardFinanceDesc",
		theme: "finance",
		cards: [
			{ face: "clock", title: "全球市场时钟", x: 0, y: 0, w: 356, h: 252 },
			{ face: "fx", title: "主要汇率", x: 368, y: 0, w: 356, h: 252 },
			{ face: "stocks", title: "核心标的盯盘", x: 736, y: 0, w: 356, h: 252 },
			{ face: "hs300", title: "沪深300", x: 0, y: 264, w: 724, h: 384 },
			{ face: "temp", title: "市场温度", x: 736, y: 264, w: 356, h: 384 },
			{ face: "heatwall", title: "板块涨跌热力", x: 0, y: 660, w: 540, h: 296 },
			{ face: "portfolio", title: "资产配置与收益", x: 552, y: 660, w: 540, h: 296 },
		],
	},
	{
		id: "hello",
		titleKey: "settings.boardHelloTitle",
		subtitleKey: "settings.boardHelloDesc",
		theme: "workbench",
		cards: [
			{ face: "today", title: "今日待办", x: 0, y: 0, w: 448, h: 384 },
			{ face: "focus", title: "专注番茄钟", x: 460, y: 0, w: 316, h: 384 },
			{ face: "schedule", title: "今日节奏", x: 788, y: 0, w: 304, h: 186 },
			{ face: "notes", title: "快速便签", x: 788, y: 198, w: 304, h: 186 },
			{ face: "weekly", title: "本周专注统计", x: 0, y: 396, w: 540, h: 252 },
			{ face: "ambient", title: "环境音混音台", x: 552, y: 396, w: 540, h: 252 },
		],
	},
	{
		id: "dev-pulse",
		titleKey: "settings.boardDevPulseTitle",
		subtitleKey: "settings.boardDevPulseDesc",
		theme: "engineering",
		cards: [
			{ face: "sprint", title: "冲刺进度", x: 0, y: 0, w: 356, h: 220 },
			{ face: "reviews", title: "审查队列", x: 368, y: 0, w: 356, h: 220 },
			{ face: "ci", title: "CI 构建健康度", x: 736, y: 0, w: 356, h: 220 },
			{ face: "commits", title: "近 12 周提交热力", x: 0, y: 232, w: 724, h: 264 },
			{ face: "latency", title: "接口延迟分布", x: 736, y: 232, w: 356, h: 264 },
			{ face: "release", title: "发布流水线", x: 0, y: 508, w: 1092, h: 164 },
		],
	},
	{
		id: "life-hub",
		titleKey: "settings.boardLifeHubTitle",
		subtitleKey: "settings.boardLifeHubDesc",
		theme: "life",
		cards: [
			{ face: "habits", title: "饮水与习惯", x: 0, y: 0, w: 356, h: 296 },
			{ face: "breath", title: "呼吸引导", x: 368, y: 0, w: 356, h: 296 },
			{ face: "calendar", title: "日历与倒数", x: 736, y: 0, w: 356, h: 296 },
			{ face: "woodblock", title: "解压木鱼", x: 0, y: 308, w: 540, h: 296 },
			{ face: "quotes", title: "灵感与今日摘录", x: 552, y: 308, w: 540, h: 296 },
		],
	},
];
