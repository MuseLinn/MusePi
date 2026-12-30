import{e,n,my,py,io}from"./8cqjm2ms.js";import{o,s}from"./87evjw16.js";function y2(){try{return localStorage.getItem("musepi-gui-sound")!=="0"}catch{return!0}}function E1(){try{return localStorage.getItem("musepi-gui-motion")??"full"}catch{return"full"}}var J={send:"chime",first:"sparkle",complete:"ready",question:"arrival",approval:"pulse","approval-ok":"success","approval-deny":"press",subtask:"droplet",switch:"none",stop:"release",tool:"none","dictation-start":"toggle","dictation-stop":"release",error:"error"},ae=new Set(my);function ce(r){return`musepi-gui-sfx:${r}`}function le(r){try{let t=localStorage.getItem(ce(r));if(t==="none"||t&&ae.has(t))return t}catch{}return J[r]}function qe(r){if(!y2())return;if(w2())return;let t=le(r);if(t==="none")return;try{io(t)}catch{}}var ue="musepi-gui-volume";function fe(){try{let r=localStorage.getItem(ue);if(r!==null){let t=Number(r);if(Number.isFinite(t)&&t>=0&&t<=1)return t}}catch{}return 1}try{py(fe())}catch{}var me="musepi-gui-quiet-hours";function de(){try{let r=localStorage.getItem(me);if(!r)return null;let t=JSON.parse(r);if(typeof t.from==="string"&&typeof t.to==="string"&&/^\d{2}:\d{2}$/.test(t.from)&&/^\d{2}:\d{2}$/.test(t.to))return{from:t.from,to:t.to}}catch{}return null}var z=(r)=>{let[t,c]=r.split(":").map((i)=>Number.parseInt(i,10));return(t??0)*60+(c??0)};function w2(){let r=de();if(!r)return!1;let t=new Date,c=t.getHours()*60+t.getMinutes(),i=z(r.from),u=z(r.to);return i<=u?c>=i&&c<u:c>=i||c<u}var Ce=new Set(Object.values(J).filter((r)=>r!=="none"));var w=o(s(),1);var D={idle:{c1:[.3,.72,.62],c2:[.92,.74,.42],c3:[.14,.32,.36],speed:.85,distort:.26,ring:.38,glow:.76},recording:{c1:[.98,.5,.24],c2:[1,.82,.44],c3:[.78,.28,.22],speed:1.4,distort:.4,ring:.56,glow:.9},listening:{c1:[.98,.5,.24],c2:[1,.82,.44],c3:[.78,.28,.22],speed:1.4,distort:.4,ring:.56,glow:.9},downloading:{c1:[.34,.52,.92],c2:[.58,.44,.9],c3:[.16,.28,.54],speed:1.5,distort:.22,ring:.52,glow:.78},transcribing:{c1:[.34,.52,.92],c2:[.58,.44,.9],c3:[.16,.28,.54],speed:1.85,distort:.32,ring:.48,glow:.84},inserting:{c1:[.18,.68,.58],c2:[.6,.86,.52],c3:[.1,.34,.4],speed:2.1,distort:.26,ring:.68,glow:.86},thinking:{c1:[.34,.52,.92],c2:[.58,.44,.9],c3:[.16,.28,.54],speed:1.85,distort:.32,ring:.42,glow:.84},working:{c1:[.18,.68,.58],c2:[.6,.86,.52],c3:[.1,.34,.4],speed:2.25,distort:.28,ring:.78,glow:.88},done:{c1:[.92,.66,.28],c2:[.34,.74,.56],c3:[.58,.36,.2],speed:1.05,distort:.2,ring:.64,glow:.95},error:{c1:[.88,.32,.28],c2:[.96,.54,.44],c3:[.42,.12,.12],speed:.75,distort:.18,ring:.44,glow:.76}},pe=`
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
	v_uv = a_pos * 0.5 + 0.5;
	gl_Position = vec4(a_pos, 0.0, 1.0);
}
`,ge=`
precision highp float;
varying vec2 v_uv;
uniform float u_time;
uniform float u_distort;
uniform float u_energy;
uniform float u_ring;
uniform float u_glow;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;

float hash(vec2 p) {
	return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(
		mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
		mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
		f.y
	);
}

float fbm(vec2 p) {
	float v = 0.0;
	float a = 0.5;
	mat2 r = mat2(0.8, 0.6, -0.6, 0.8);
	for (int i = 0; i < 3; i++) {
		v += a * noise(p);
		p = r * p * 2.02 + vec2(1.7, -1.2);
		a *= 0.5;
	}
	return v;
}

void main() {
	vec2 uv = (v_uv - 0.5) * 2.0;
	float r = length(uv);
	float ang = atan(uv.y, uv.x);
	float w = sin(ang * 3.0 + u_time * 1.4) * 0.5
		+ cos(ang * 5.0 - u_time * 1.8) * 0.3
		+ sin(ang * 2.0 + u_time * 0.8) * 0.2;
	float blobR = 0.52 + u_energy * 0.13 + w * (u_distort * (0.055 + u_energy * 0.14));
	float halo = exp(-max(r - blobR, 0.0) * 4.4) * (0.34 + u_energy * 0.34) * u_glow;
	vec2 nUv = uv / max(blobR, 0.001);
	float q = fbm(nUv * 1.6 + vec2(u_time * 0.28, -u_time * 0.22));
	float f = fbm(nUv * 2.1 + vec2(q * 1.7 - u_time * 0.32, q * 1.2 + u_time * 0.22));
	vec3 col = mix(u_c3, u_c1, smoothstep(0.18, 0.78, f));
	col = mix(col, u_c2, smoothstep(0.45, 0.92, q * 0.6 + f * 0.55));
	float z = sqrt(max(0.0, 1.0 - min(dot(nUv, nUv), 1.0)));
	float fres = pow(1.0 - z, 2.4);
	col += mix(u_c2, vec3(1.0, 0.96, 0.90), 0.28) * fres * (0.58 + u_ring * 0.42);
	float edge = smoothstep(blobR + 0.03, blobR - 0.02, r);
	vec3 ringCol = mix(u_c1, u_c2, 0.5 + 0.5 * cos(ang - u_time * 1.5));
	float ring = exp(-abs(r - (blobR + 0.085)) * 30.0) * u_ring * (0.58 + u_energy * 0.65);
	vec3 rgb = mix(u_c1 * halo + ringCol * ring, col, edge);
	rgb = rgb / (rgb + vec3(0.72)) * 1.24;
	gl_FragColor = vec4(rgb, clamp(edge + halo * 0.85 + ring * 0.78, 0.0, 1.0));
}
`;function Z(r,t,c){let i=r.createShader(t);if(!i)return null;if(r.shaderSource(i,c),r.compileShader(i),!r.getShaderParameter(i,r.COMPILE_STATUS))return r.deleteShader(i),null;return i}function sl({phase:r="idle",level:t=0,levelRef:c,size:i=24,paused:u=!1,className:f}){let l=w.useRef(null),m=w.useRef(r),x=w.useRef(t),g=w.useRef(u),[S,p]=w.useState(!1);m.current=r,x.current=t,g.current=u,w.useEffect(()=>{let N=E1();if(N==="off"||typeof window<"u"&&typeof window.matchMedia==="function"&&window.matchMedia("(prefers-reduced-motion: reduce)").matches){p(!0);return}let _=l.current;if(!_)return;let a=_.getContext("webgl",{alpha:!0,antialias:!0,premultipliedAlpha:!1});if(!a){p(!0);return}let U=Z(a,a.VERTEX_SHADER,pe),H=Z(a,a.FRAGMENT_SHADER,ge),h=a.createProgram();if(!U||!H||!h){p(!0);return}if(a.attachShader(h,U),a.attachShader(h,H),a.linkProgram(h),!a.getProgramParameter(h,a.LINK_STATUS)){p(!0);return}a.useProgram(h);let V=a.createBuffer();a.bindBuffer(a.ARRAY_BUFFER,V),a.bufferData(a.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),a.STATIC_DRAW);let j=a.getAttribLocation(h,"a_pos");a.enableVertexAttribArray(j),a.vertexAttribPointer(j,2,a.FLOAT,!1,0,0);let R={time:a.getUniformLocation(h,"u_time"),distort:a.getUniformLocation(h,"u_distort"),energy:a.getUniformLocation(h,"u_energy"),ring:a.getUniformLocation(h,"u_ring"),glow:a.getUniformLocation(h,"u_glow"),c1:a.getUniformLocation(h,"u_c1"),c2:a.getUniformLocation(h,"u_c2"),c3:a.getUniformLocation(h,"u_c3")},C=D[m.current]??D.idle,d={c1:[...C.c1],c2:[...C.c2],c3:[...C.c3],speed:C.speed,distort:C.distort,ring:C.ring,glow:C.glow},F=.2,B=0,K=performance.now(),q=0,Q=!1,G=(E)=>{E.preventDefault(),Q=!0,p(!0)};_.addEventListener("webglcontextlost",G);let ne=Math.min(typeof window<"u"?window.devicePixelRatio||1:1,2),O=Math.max(1,Math.round(i*ne));if(_.width!==O||_.height!==O)_.width=O,_.height=O;a.viewport(0,0,O,O);let X=(E)=>{if(Q)return;let W=Math.min((E-K)/1e3,.05);K=E;let oe=typeof document<"u"&&document.visibilityState==="hidden";if(!g.current&&!oe){let P=m.current,L=D[P]??D.idle,A=1-Math.exp(-W*6.5);for(let y=0;y<3;y++)d.c1[y]+=(L.c1[y]-d.c1[y])*A,d.c2[y]+=(L.c2[y]-d.c2[y])*A,d.c3[y]+=(L.c3[y]-d.c3[y])*A;d.speed+=(L.speed-d.speed)*A,d.distort+=(L.distort-d.distort)*A,d.ring+=(L.ring-d.ring)*A,d.glow+=(L.glow-d.glow)*A;let Y=Math.min(1,Math.max(0,c?.current??x.current??0)),ie=Y>.01?Math.min(1,Y**.58*1.18):0,T;if(P==="idle")T=.14+.055*Math.sin(E*.0016);else if(P==="transcribing"||P==="inserting"||P==="downloading")T=.3+.11*Math.sin(E*.0062);else if(P==="done")T=.24+.04*Math.sin(E*.0024);else{let y=.16+.045*Math.sin(E*.0024);T=Math.max(y,ie)}let se=T>F?18:6.5;F+=(T-F)*(1-Math.exp(-W*se)),B+=W*(N==="reduced"?d.speed*.35:d.speed),a.clearColor(0,0,0,0),a.clear(a.COLOR_BUFFER_BIT),a.enable(a.BLEND),a.blendFunc(a.SRC_ALPHA,a.ONE_MINUS_SRC_ALPHA),a.uniform1f(R.time,B),a.uniform1f(R.distort,d.distort),a.uniform1f(R.energy,F),a.uniform1f(R.ring,d.ring),a.uniform1f(R.glow,d.glow),a.uniform3fv(R.c1,d.c1),a.uniform3fv(R.c2,d.c2),a.uniform3fv(R.c3,d.c3),a.drawArrays(a.TRIANGLES,0,6)}q=requestAnimationFrame(X)};return q=requestAnimationFrame(X),()=>{cancelAnimationFrame(q),_.removeEventListener("webglcontextlost",G),a.deleteBuffer(V),a.deleteProgram(h),a.deleteShader(U),a.deleteShader(H)}},[c,i]);let b={width:i,height:i,display:"inline-flex",alignItems:"center",justifyContent:"center",flexShrink:0},v=r==="error"?"radial-gradient(circle at 35% 30%, #f9b5a6, #d9523e 56%, #5c1e1a)":r==="recording"||r==="listening"?"radial-gradient(circle at 35% 30%, #ffd599, #ea6f3a 56%, #7d2c20)":r==="transcribing"||r==="thinking"||r==="downloading"?"radial-gradient(circle at 35% 30%, #b8d0ff, #4f79e0 56%, #243b7a)":r==="done"?"radial-gradient(circle at 35% 30%, #ffe6a8, #e0a33f 56%, #3c8c69)":"radial-gradient(circle at 35% 30%, #ffe0a3, #3da892 52%, #1d444d)";return e("span",{className:`gui-voice-orb${f?` ${f}`:""}`,"data-phase":r,style:b,"aria-hidden":"true",children:S?e("span",{style:{width:"78%",height:"78%",borderRadius:"50%",background:v,boxShadow:"0 0 12px color-mix(in srgb, currentColor 28%, transparent)",transition:"background 360ms ease, box-shadow 360ms ease"}}):e("canvas",{ref:l,style:{width:"100%",height:"100%",display:"block"}})})}function he(r){let t=[];for(let c of r.split(/\r?\n/)){let i=c.trim();if(!i||i.startsWith("#"))continue;let u=i.search(/=>|->|→/);if(u<0)continue;let f=i.slice(0,u).trim(),l=i.startsWith("=>",u)||i.startsWith("->",u)?2:1,m=i.slice(u+l).trim();if(!f)continue;t.push({from:f,to:m})}return t}function be(r,t){let c=r,i=0,u=[...t].sort((f,l)=>l.from.length-f.from.length);for(let{from:f,to:l}of u){if(!f)continue;let m=c.split(f).length-1;if(m>0)i+=m,c=c.split(f).join(l)}return{text:c,count:i}}var ve="嗯呃唔欸诶",xe="到的是成在给从为";function Se(r){let t=r.match(/[^，。；]+[，。；]?/g)??[];if(t.length<2)return r;let c=/^(?:不对(?:的|是)?|不是|改成|更正为?|应该是|no wait)(.+)?$/i,i=(l)=>l.replace(/[，。；]+$/,""),u=(l)=>l.slice(i(l).length),f=[];for(let l=0;l<t.length;l++){let m=t[l],x=c.exec(i(m).trim());if(!x){f.push(m);continue}let g=(x[1]??"").trim();if(f.length===0){if(g)f.push(g+u(m));continue}let S=f.pop(),p=i(S),b="";for(let v=p.length-1;v>0;v--)if(xe.includes(p[v])){b=p.slice(0,v+1);break}if(g)f.push(b+g+u(m));else if(l+1<t.length){let v=t[l+1];f.push(b+i(v).trim()+u(v)),l++}else f.push(S)}return f.join("")}function ye(r){let t=Se(r);t=t.replace(/(^|[，。；]\s*)那个[，,](?=\S)/g,"$1");let c=`[${ve}]+`;return t=t.replace(new RegExp(`(^|[，。；])${c}[，,]\\s*`,"g"),"$1"),t=t.replace(new RegExp(`(^|[，。；、\\s])${c}(?=[，。；、\\s]|$)`,"g"),"$1"),t=t.replace(/\b(?:um|uh|erm|hmm)\b[, ]*/gi,""),t=t.replace(/\b([A-Za-z][A-Za-z0-9']*|[0-9]+)(\s+\1\b)+/gi,"$1"),t=t.replace(/([的了呢吧吗])\1+/g,"$1"),t=t.replace(/[ \t]+([，。！？；：、,.!?;:])/g,"$1"),t=t.replace(/([，。；：、])\s+/g,"$1"),t=t.replace(/([，。、,])\1+/g,"$1"),t=t.replace(/[ \t]{2,}/g," "),t=t.replace(/[、，,]\s*$/,""),t.trim()}function te(r){let t=r.trim();if(!t)return!1;if(/^\d[\d\s.,，。:：%]*$/.test(t))return!0;if(t.includes("`"))return!0;let c=t.split(/\r?\n/);return c.length>=2&&c.some((i)=>/^\s*(?:const|let|var|function|import|export|return|if\s*\(|for\s*\()/.test(i))}function c4(r){let t=r.trim();if(!t)return!0;if(te(t))return!0;if(t.length<=3)return!0;return!1}function T1(r,t){let c=[];if(r.modelKey)c.push(r.modelKey);if(typeof r.processingMs==="number"&&r.processingMs>0)c.push(`${r.processingMs} ms`);if(r.cleaned)c.push(t("Cleaned"));if(typeof r.replacedCount==="number"&&r.replacedCount>0)c.push(`${r.replacedCount} ${t("replacements applied")}`);if(r.enhanced)c.push(t("Enhanced"));return c.join(" · ")}var ee=24;function u4(r,t){let c=(_)=>_.match(/\s+|[\u3400-\u9fff\uf900-\ufaff]|[^\s\u3400-\u9fff\uf900-\ufaff]+/g)??[],i=c(r),u=c(t);if(i.join("")===u.join(""))return null;let f=0;while(f<i.length&&f<u.length&&i[f]===u[f])f++;let l=0;while(l<i.length-f&&l<u.length-f&&i[i.length-1-l]===u[u.length-1-l])l++;let m=i.slice(f,i.length-l),x=u.slice(f,u.length-l);if(m.length===0||x.length===0)return null;let g=f>0?f-1:0,S=l>0?i.length-l+1:i.length,p=l>0?u.length-l+1:u.length,b=i.slice(g,S),v=u.slice(g,p);if(b.length>ee||v.length>ee)return null;let N=b.join("").trim(),k=v.join("").trim();if(!N||!k||N===k)return null;return{from:N,to:k}}function d4(r,t){let c=r.trim(),i=c,u=!1;if(t.cleanup&&!te(c))i=ye(i),u=i!==c;let{text:f,count:l}=be(i,he(t.replacements));return{text:f.trim(),replacedCount:l,cleaned:u}}var I=o(s(),1);var _e=[.55,.8,1,.9,1,.9,1,.8,.55],we=[1.1,.55,0],Re=we.flatMap((r)=>_e.map((t)=>({w:t,t:r})));function re(r){let t=Math.min(1,Math.max(0,r));return t>.012?Math.min(1,t**.65*1.28):0}function R1({level:r,levelRef:t,small:c=!1,className:i}){let u=I.useRef(null);I.useEffect(()=>{if(!t)return;let l=0,m=0,x=performance.now(),g=(S)=>{let p=Math.min(50,S-x)/16.7;x=S;let b=re(t.current??0),v=b>m?.52:.14;m+=(b-m)*Math.min(1,v*p),u.current?.style.setProperty("--voice-level",m.toFixed(3)),l=requestAnimationFrame(g)};return l=requestAnimationFrame(g),()=>cancelAnimationFrame(l)},[t]);let f=r!==void 0&&!t?{"--voice-level":re(r).toFixed(3)}:void 0;return e("div",{ref:u,className:`gui-dotlevel${c?" gui-dotlevel--sm":""}${i?` ${i}`:""}`,style:f,"aria-hidden":"true",children:Re.map((l,m)=>e("span",{className:"gui-dotlevel-dot",style:{"--dot-w":l.w,"--dot-t":l.t}},m))})}var M=o(s(),1);function fh({text:r,className:t,stepMs:c=24,durationMs:i=240}){let[u,f]=M.useState(r),[l,m]=M.useState(null),x=M.useRef(r);M.useEffect(()=>{if(r===x.current)return;x.current=r,m(u),f(r);let S=i+c*Math.max(u.length,r.length),p=window.setTimeout(()=>m(null),S);return()=>window.clearTimeout(p)},[r]);let g=(S)=>S.split("").map((p,b)=>e("span",{className:"gui-text-morph__char",style:{animationDelay:`${b*c}ms`,animationDuration:`${i}ms`},children:p===" "?" ":p},`${b}:${p}`));return n("span",{className:`gui-text-morph${t?` ${t}`:""}`,"aria-label":r,role:"text",children:[l!==null&&e("span",{className:"gui-text-morph__layer gui-text-morph__layer--out","aria-hidden":"true",children:g(l)}),e("span",{className:"gui-text-morph__layer gui-text-morph__layer--in",children:g(u)})]})}
export{y2,E1,qe,w2,sl,c4,T1,u4,d4,R1,fh};
