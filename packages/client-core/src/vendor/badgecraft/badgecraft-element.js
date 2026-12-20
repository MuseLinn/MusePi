/*! badgecraft 0.3.2 (MIT) — https://github.com/ParthJadhav/badgecraft — dist/element.js bundled locally as a classic IIFE script (no CDN). */
(()=>{var{defineProperty:qe,getOwnPropertyNames:Ot,getOwnPropertyDescriptor:qt}=Object,Xt=Object.prototype.hasOwnProperty;function $t(t){return this[t]}var Wt=(t)=>{var e=(nt??=new WeakMap).get(t),r;if(e)return e;if(e=qe({},"__esModule",{value:!0}),t&&typeof t==="object"||typeof t==="function"){for(var n of Ot(t))if(!Xt.call(e,n))qe(e,n,{get:$t.bind(t,n),enumerable:!(r=qt(t,n))||r.enumerable})}return nt.set(t,e),e},nt;var Ht=(t)=>t;function Vt(t,e){this[t]=Ht.bind(null,e)}var Gt=(t,e)=>{for(var r in e)qe(t,r,{get:e[r],enumerable:!0,configurable:!0,set:Vt.bind(e,r)})};var Kn={};Gt(Kn,{defineBadgecraft:()=>_t});function ce(t){if(t===null||typeof t!=="object")return JSON.stringify(t)??"undefined";if(Array.isArray(t))return`[${t.map(ce).join(",")}]`;let e=t;return`{${Object.keys(e).filter((n)=>e[n]!==void 0&&typeof e[n]!=="function").sort().map((n)=>`${JSON.stringify(n)}:${ce(e[n])}`).join(",")}}`}function rt(t,e=0){let r=3735928559^e,n=1103547991^e;for(let i=0;i<t.length;i++){let o=t.charCodeAt(i);r=Math.imul(r^o,2654435761),n=Math.imul(n^o,1597334677)}return r=Math.imul(r^r>>>16,2246822507)^Math.imul(n^n>>>13,3266489909),n=Math.imul(n^n>>>16,2246822507)^Math.imul(r^r>>>13,3266489909),(4294967296*(2097151&n)+(r>>>0)).toString(36)}var G=(t,e,r)=>t<e?e:t>r?r:t,S=(t,e,r=-1/0,n=1/0)=>typeof t==="number"&&Number.isFinite(t)?G(t,r,n):e;function Ye(t){let e={};for(let r of Object.keys(t))if(t[r]!==void 0)e[r]=t[r];return e}var ot={studio:{top:"#727984",horizon:"#20232a",bottom:"#101116",intensity:1,lights:[{azimuth:-12,elevation:8,size:[90,65],intensity:0.22,color:"#ffffff",softness:1},{azimuth:-36,elevation:38,size:[58,65],intensity:4.5,color:"#fff8ef",softness:0.45},{azimuth:48,elevation:12,size:[16,85],intensity:3.2,color:"#e9f1ff",softness:0.35},{azimuth:0,elevation:72,size:[135,24],intensity:3.8,color:"#ffffff",softness:0.5},{azimuth:-120,elevation:20,size:[24,65],intensity:1.8,color:"#ffffff",softness:0.4},{azimuth:135,elevation:30,size:34,shape:"circle",intensity:2,color:"#fff2dd",softness:0.6}]},soft:{top:"#c9ccd2",horizon:"#8a8c91",bottom:"#3a3a3d",intensity:1,lights:[{azimuth:0,elevation:25,size:[160,70],intensity:1.2,color:"#ffffff",softness:1},{azimuth:-60,elevation:45,size:[80,60],intensity:2,color:"#fffaf0",softness:1}]},sunset:{top:"#3b3f7a",horizon:"#e0806a",bottom:"#1a1012",intensity:1,lights:[{azimuth:-55,elevation:12,size:26,shape:"circle",intensity:14,color:"#ffb46b",softness:0.6},{azimuth:0,elevation:15,size:[120,40],intensity:0.9,color:"#ffc7a8",softness:1},{azimuth:70,elevation:40,size:[60,40],intensity:1.6,color:"#8fa6ff",softness:0.8}]},night:{top:"#101218",horizon:"#07080b",bottom:"#020203",intensity:1,lights:[{azimuth:-30,elevation:40,size:[30,22],intensity:9,color:"#ffffff",softness:0.35},{azimuth:115,elevation:25,size:[16,60],intensity:5,color:"#dfe8ff",softness:0.3},{azimuth:-135,elevation:15,size:[14,50],intensity:4,color:"#ffffff",softness:0.3},{azimuth:0,elevation:10,size:[90,30],intensity:0.45,color:"#ffffff",softness:1}]},neon:{top:"#1a1030",horizon:"#101018",bottom:"#050508",intensity:1,lights:[{azimuth:-45,elevation:25,size:[20,80],intensity:6,color:"#ff3fa4",softness:0.4},{azimuth:45,elevation:25,size:[20,80],intensity:6,color:"#2fd8ff",softness:0.4},{azimuth:0,elevation:60,size:[120,18],intensity:3,color:"#b98cff",softness:0.6},{azimuth:0,elevation:10,size:[100,40],intensity:0.8,color:"#ffffff",softness:1}]}};function it(t){return{top:t.top??"#555555",horizon:t.horizon??"#222222",bottom:t.bottom??"#080808",intensity:S(t.intensity,1,0,1e4),lights:(t.lights??[]).map((e)=>{let r=e.size??30,[n,i]=Array.isArray(r)?r:[r,r];return{azimuth:S(e.azimuth,0)%360,elevation:S(e.elevation,0,-90,90),size:[S(n,30,0.001,170),S(i,30,0.001,170)],shape:e.shape??"rect",color:e.color??"#ffffff",intensity:S(e.intensity,1,0,1e4),softness:S(e.softness,0.5,0,1)}})}}function jt(t){if(!t)t="studio";if(typeof t==="string"){if(Object.prototype.hasOwnProperty.call(ot,t))return{kind:"procedural",spec:it(ot[t]),key:`preset:${t}`};t={url:t}}if("url"in t){let r={url:t.url,intensity:S(t.intensity,1,0,1e4)};return{kind:"image",spec:r,key:`url:${r.url}|${r.intensity}`}}let e=it(t);return{kind:"procedural",spec:e,key:`proc:${ce(e)}`}}var st={color:"#ffffff",useSvgColor:!1,metalness:0,roughness:0.4,clearcoat:0,clearcoatRoughness:0.05,ior:1.5,iridescence:0,iridescenceThickness:450,flakes:0,flakeScale:220,brushed:0,brushDirection:"circular",emissive:0},U=(t,e,r={})=>({color:t,metalness:1,roughness:e,...r}),Xe={gold:U("#f7dc8f",0.24),"rose-gold":U("#f6b99c",0.22),"white-gold":U("#efe7d2",0.2),"matte-gold":U("#f0d284",0.48),"brushed-gold":U("#f7dc8f",0.34,{brushed:0.7,brushDirection:"circular"}),silver:U("#f1f0ee",0.24),"brushed-silver":U("#e9e9ea",0.3,{brushed:0.7,brushDirection:"circular"}),platinum:U("#d8d3cb",0.22),chrome:U("#e6e9ec",0.04),copper:U("#f2a27c",0.24),bronze:U("#d69a5c",0.32),brass:U("#e9c46f",0.26),titanium:U("#b9b2a9",0.3),gunmetal:U("#6b6d73",0.28),"black-chrome":U("#3c3d42",0.1),enamel:{useSvgColor:!0,metalness:0,roughness:0.28,clearcoat:1,clearcoatRoughness:0.09},"matte-enamel":{useSvgColor:!0,metalness:0,roughness:0.62,clearcoat:0.15,clearcoatRoughness:0.4},candy:{useSvgColor:!0,metalness:0.85,roughness:0.3,clearcoat:1,clearcoatRoughness:0.04},glitter:{useSvgColor:!0,metalness:0.2,roughness:0.35,clearcoat:1,clearcoatRoughness:0.04,flakes:0.9,flakeScale:260},pearl:{color:"#f4eee6",metalness:0.15,roughness:0.28,clearcoat:1,clearcoatRoughness:0.05,iridescence:0.7,iridescenceThickness:560},holographic:U("#f2f2f4",0.18,{iridescence:1,iridescenceThickness:420,flakes:0.4}),onyx:{color:"#191b20",metalness:0,roughness:0.28,clearcoat:1,clearcoatRoughness:0.1},obsidian:{color:"#0e0e10",metalness:0,roughness:0.2,clearcoat:1,clearcoatRoughness:0.03}},at={metal:"gold",enamel:"enamel",base:"onyx",accent:"silver"};function Ae(t,e){let r=t??at[e],n;if(typeof r==="string")n=Xe[r]??Xe[at[e]];else{let{preset:s,...l}=r;n={...s?Xe[s]:{},...Ye(l)}}let i={...st,...Ye(n)},o={metalness:[0,1],roughness:[0,1],clearcoat:[0,1],clearcoatRoughness:[0,1],ior:[1,3],iridescence:[0,1],iridescenceThickness:[100,1200],flakes:[0,1],flakeScale:[1,1e4],brushed:[0,1],emissive:[0,1]};for(let s of Object.keys(o)){let[l,a]=o[s];i[s]=Number.isFinite(i[s])?G(i[s],l,a):st[s]}if(n.useSvgColor===void 0&&e==="enamel"&&!n.color)i.useSvgColor=!0;return i}var re=(t)=>Math.round(t*1000)/1000;function Je(t,e){let r=t.length,n="";for(let i=0;i<r;i++){let o=t[i],s=t[(i-1+r)%r],l=t[(i+1)%r],a=Math.hypot(s[0]-o[0],s[1]-o[1]),h=Math.hypot(l[0]-o[0],l[1]-o[1]),f=Math.min(e,a/2,h/2),c=[o[0]+(s[0]-o[0])/a*f,o[1]+(s[1]-o[1])/a*f],u=[o[0]+(l[0]-o[0])/h*f,o[1]+(l[1]-o[1])/h*f];n+=`${i===0?"M":"L"}${re(c[0])} ${re(c[1])}Q${re(o[0])} ${re(o[1])} ${re(u[0])} ${re(u[1])}`}return`${n}Z`}function $e(t,e,r,n,i=50,o=50){let s=[];for(let l=0;l<t;l++){let a=(r+360/t*l)*Math.PI/180;s.push([i+Math.cos(a)*e,o+Math.sin(a)*e])}return Je(s,n)}function Yt(t,e,r,n){let i=[];for(let o=0;o<t*2;o++){let s=o%2===0?e:r,l=(-90+180/t*o)*Math.PI/180;i.push([50+Math.cos(l)*s,50+Math.sin(l)*s])}return Je(i,n)}var We={circle:"M50 3A47 47 0 1 1 50 97A47 47 0 1 1 50 3Z",hexagon:$e(6,48,-90,9),octagon:$e(8,48,-67.5,6),shield:"M14 13Q50 1 86 13L86 47C86 72 70 88 50 97C30 88 14 72 14 47Z",square:Je([[5,5],[95,5],[95,95],[5,95]],16),diamond:$e(4,48,-90,8),star:Yt(5,49,27,5)},Z=100000000000000000000;function Kt(t){return{f:new Float64Array(t),z:new Float64Array(t+1),v:new Int32Array(t)}}function He(t,e,r,n,i,o){let{f:s,z:l,v:a}=i,h=0;while(h<n&&t[e+h*r]>=Z)h++;if(h===n){if(o)for(let f=0;f<n;f++)o[e+f*r]=f;return}a[0]=h,l[0]=-Z,l[1]=Z,s[h]=t[e+h*r];for(let f=h+1,c=0;f<n;f++){let u=t[e+f*r];if(u>=Z)continue;s[f]=u;let m=f*f,x;do{let v=a[c];x=(s[f]-s[v]+m-v*v)/(f-v)/2}while(x<=l[c]&&--c>-1);c++,a[c]=f,l[c]=x,l[c+1]=Z}for(let f=0,c=0;f<n;f++){while(l[c+1]<f)c++;let u=a[c],m=f-u;if(t[e+f*r]=s[u]+m*m,o)o[e+f*r]=u}}function lt(t,e,r,n){for(let i=0;i<n;i+=32)for(let o=0;o<r;o+=32){let s=Math.min(i+32,n),l=Math.min(o+32,r);for(let a=i;a<s;a++)for(let h=o;h<l;h++)e[h*n+a]=t[a*r+h]}}function yt(t,e,r){let n=Kt(Math.max(e,r)),i=new Int32Array(e*r),o=new Int32Array(e*r),s=e>=512&&r>=512;if(s){let a=new Float32Array(e*r);lt(t,a,e,r);for(let h=0;h<e;h++)He(a,h*r,1,r,n,i);lt(a,t,r,e)}else for(let a=0;a<e;a++)He(t,a,e,r,n,i);for(let a=0;a<r;a++)He(t,a*e,1,e,n,o);let l=o;for(let a=0;a<r;a++){let h=a*e;for(let f=0;f<e;f++){let c=o[h+f],u=i[s?c*r+a:h+c];l[h+f]=u*e+c}}return l}function Zt(t,e,r){let n=Math.abs(t),i=Math.abs(e);if(n<i){let s=n;n=i,i=s}if(i<0.000001)return 0.5-r;let o=0.5*i/n;if(r<o)return 0.5*(n+i)-Math.sqrt(2*n*i*r);if(r<1-o)return(0.5-r)*n;return-0.5*(n+i)+Math.sqrt(2*n*i*(1-r))}function xt(t,e,r,n={}){let i=n.insideOnly??!1,o=(n.refineWithin??1/0)**2,s=Math.min(o,2304),l=e*r,a=new Float32Array(l),h=new Float32Array(l),f=new Float32Array(l),c=new Float32Array(l),u=new Float32Array(l),m=new Uint8Array(l),x=0,v=(g,y)=>t[(y<0?0:y>=r?r-1:y)*e+(g<0?0:g>=e?e-1:g)];for(let g=0;g<r;g++){let y=g>0&&g<r-1;for(let M=0;M<e;M++){let w=g*e+M,k=t[w],N;if(k>0&&k<1)N=!0;else if(y&&M>0&&M<e-1){let T=t[w-1],P=t[w+1],B=t[w-e],q=t[w+e];N=k<=0?T>=1||P>=1||B>=1||q>=1:T<=0||P<=0||B<=0||q<=0}else N=k<=0?Math.max(v(M-1,g),v(M+1,g),v(M,g-1),v(M,g+1))>=1:Math.min(v(M-1,g),v(M+1,g),v(M,g-1),v(M,g+1))<=0;if(!N){a[w]=Z;continue}a[w]=0,m[w]=1,x++;let I=v(M+1,g-1)+2*v(M+1,g)+v(M+1,g+1)-v(M-1,g-1)-2*v(M-1,g)-v(M-1,g+1),b=v(M-1,g+1)+2*v(M,g+1)+v(M+1,g+1)-v(M-1,g-1)-2*v(M,g-1)-v(M+1,g-1),R=Math.hypot(I,b);if(R>0.0001){let T=I/R,P=b/R;c[w]=T,u[w]=P;let B=Zt(T,P,k);h[w]=M+T*B,f[w]=g+P*B}else h[w]=M,f[w]=g}}let p=new Float32Array(l);if(x===0){let g=t[0]>=0.5?e+r:-(e+r);return p.fill(g),p}let A=yt(a,e,r);for(let g=0;g<r;g++)for(let y=0;y<e;y++){let M=g*e+y;if(i&&t[M]<=0)continue;let w=A[M];if(a[M]>o){let W=Math.sqrt(a[M]);p[M]=t[M]>=0.5?W:-W;continue}let k=a[M]<s?2:1,N=w%e,I=(w-N)/e,b=w,R=1/0,T=Math.max(0,N-k),P=Math.min(e-1,N+k),B=Math.min(r-1,I+k);for(let W=Math.max(0,I-k);W<=B;W++){let Me=W*e;for(let D=Me+T;D<=Me+P;D++){if(!m[D])continue;let ue=y-h[D],O=g-f[D],he=ue*ue+O*O;if(he<R)R=he,b=D}}let q=y-h[b],te=g-f[b],C=Math.sqrt(R),xe=q*c[b]+te*u[b],De=C<1.5&&(c[b]!==0||u[b]!==0)?xe>=0:t[M]>=0.5;p[M]=De?C:-C}return p}function ct(t,e,r,n){let i=xt(t,e,r,{insideOnly:!0,refineWithin:n});for(let o=0;o<i.length;o++)i[o]=t[o]>0?Math.max(0,i[o]):0;return i}function Mt(t,e,r,n){if(n<=0.01)return t.slice();let i=Math.max(1,Math.ceil(n*3)),o=new Float32Array(i*2+1),s=0;for(let f=-i;f<=i;f++){let c=Math.exp(-f*f/(2*n*n));o[f+i]=c,s+=c}for(let f=0;f<o.length;f++)o[f]/=s;let l=new Float32Array(e*r),a=new Float32Array(e*r),h=o.length;for(let f=0;f<r;f++){let c=f*e;for(let u=0;u<e;u++){let m=0;if(u>=i&&u<e-i){let x=c+u-i;for(let v=0;v<h;v++)m+=t[x+v]*o[v]}else for(let x=-i;x<=i;x++){let v=u+x<0?0:u+x>=e?e-1:u+x;m+=t[c+v]*o[x+i]}l[c+u]=m}}for(let f=-i;f<=i;f++){let c=o[f+i];for(let u=0;u<r;u++){let x=(u+f<0?0:u+f>=r?r-1:u+f)*e,v=u*e;for(let p=0;p<e;p++)a[v+p]+=l[x+p]*c}}return a}function Qt(t,e,r,n,i,o,s){let l=1/(2*s+1);for(let a=0;a<o;a++){let h=a*i,f=t[h]*(s+1);for(let c=1;c<=s;c++)f+=t[h+Math.min(c,i-1)];for(let c=0;c<i;c++){r[h+c]=f*l;let u=t[h+Math.min(c+s+1,i-1)],m=t[h+Math.max(c-s,0)];f+=u-m}}for(let a=0;a<i;a++)n[a]=r[a]*(s+1);for(let a=1;a<=s;a++){let h=Math.min(a,o-1)*i;for(let f=0;f<i;f++)n[f]+=r[h+f]}for(let a=0;a<o;a++){let h=a*i,f=Math.min(a+s+1,o-1)*i,c=Math.max(a-s,0)*i;for(let u=0;u<i;u++)e[h+u]=n[u]*l,n[u]+=r[f+u]-r[c+u]}}function Ie(t,e,r,n){if(n<2)return Mt(t,e,r,n);let i=3,o=Math.sqrt(12*n*n/i+1),s=Math.floor(o);if(s%2===0)s--;let l=s+2,a=Math.round((12*n*n-i*s*s-4*i*s-3*i)/(-4*s-4)),h=t,f=new Float32Array(e*r),c=new Float32Array(e*r),u=new Float32Array(e*r),m=new Float64Array(e);for(let x=0;x<i;x++){let v=x<a?s:l;Qt(h,f,u,m,e,r,v-1>>1);let p=h;h=f,f=x===0?c:p}return h}function ft(t,e,r,n,i){let o=r*n,s=new Float32Array(o);for(let f=0;f<o;f++)s[f]=t[f]*e[f];let l=Ie(s,r,n,i),a=Ie(e,r,n,i),h=new Float32Array(o);for(let f=0;f<o;f++)h[f]=a[f]>0.0001?l[f]/a[f]:t[f];return h}function Jt(t,e,r,n,i){n=n<0?0:n>e-1?e-1:n,i=i<0?0:i>r-1?r-1:i;let o=Math.floor(n),s=Math.floor(i),l=o+1<e?o+1:o,a=s+1<r?s+1:s,h=n-o,f=i-s,c=t[s*e+o],u=t[s*e+l],m=t[a*e+o],x=t[a*e+l];return(c+(u-c)*h)*(1-f)+(m+(x-m)*h)*f}var At={roles:["wire","raised","inset"],slotsA:["flat","accent","base"],slotsB:["metal","enamel"]};function en(t,e){return At[t].indexOf(e)}function tn(t){let e=t.length>>1,r=0,n=t.length-1;while(r<n){let i=t[r],o=t[r+n>>1],s=t[n],l=i<o?o<s?o:Math.max(i,s):i<s?i:Math.max(o,s),a=r,h=r,f=n;while(h<=f){let c=t[h];if(c<l)t[h++]=t[a],t[a++]=c;else if(c>l)t[h]=t[f],t[f--]=c;else h++}if(e<a)n=a-1;else if(e>f)r=f+1;else return l}return t[e]}var ut=0.6,Ue={round:0,soft:1,chamfer:2};function ht(t,e){if(t<=0)return 0;if(t>=1)return 1;if(e===Ue.round){let r=1-t;return Math.sqrt(1-r*r)}if(e===Ue.soft)return Math.sin(t*Math.PI/2);return t}function V(t,e,r){let n=t[e],i=en(e,r),o=t.size*t.size,s=new Float32Array(o);for(let l=0;l<o;l++)s[l]=n[l*4+i]/255;return s}function nn(t,e){let r=e*e,n=new Uint8Array(r),i=new Int32Array(r),o=0,s=(a)=>{if(!n[a]&&t[a]<0.5)n[a]=1,i[o++]=a};for(let a=0;a<e;a++)s(a),s((e-1)*e+a);for(let a=0;a<e;a++)s(a*e),s(a*e+e-1);while(o>0){let a=i[--o],h=a%e;if(h>0)s(a-1);if(h<e-1)s(a+1);if(a>=e)s(a-e);if(a<r-e)s(a+e)}let l=new Float32Array(r);for(let a=0;a<r;a++){if(n[a]){l[a]=t[a];continue}let h=a%e,f=h>0&&n[a-1]||h<e-1&&n[a+1]||a>=e&&n[a-e]||a<r-e&&n[a+e];l[a]=f?t[a]:1}return l}function rn(t,e,r,n,i){let o=n*n,s=new Float32Array(o),l=n*0.15,a=0.75;for(let h=0;h<n;h++)for(let f=0;f<n;f++){let c=h*n+f;if(e[c]<=0.01)continue;let u=t[c],m=r[c]>=e[c]*0.5?l:i*1.05,x=(t[f<n-1?c+1:c]-t[f>0?c-1:c])*0.5,v=(t[h<n-1?c+n:c]-t[h>0?c-n:c])*0.5,p=Math.hypot(x,v);if(p<0.2){s[c]=u;continue}let A=x/p*0.75,g=v/p*0.75,y=f,M=h,w=u,k=u,N=Math.ceil(m/0.75)+2;for(let I=0;I<N&&k<m;I++){y+=A,M+=g;let b=Jt(t,n,n,y,M);if(b<=w+0.001)break;w=b,k=b}s[c]=k}return s}function on(t){let{size:e,params:r}=t,n=e*e,i=r.profile,o=r.rim*e,s=Math.max(1,r.bevel*e),l=Math.max(1,r.edge*e),a=Math.max(1,r.domeWidth*e),h=r.floor,f=V(t,"roles","wire"),c=V(t,"roles","raised"),u=V(t,"roles","inset"),m=V(t,"slotsA","flat"),x=V(t,"slotsA","accent"),v=V(t,"slotsA","base"),p=V(t,"slotsB","metal"),A=V(t,"slotsB","enamel"),g=new Float32Array(n);for(let d=0;d<n;d++)g[d]=Math.min(1,f[d]+c[d]+u[d]+m[d]);let y=r.fillHoles?nn(g,e):g,M=new Float32Array(n);for(let d=0;d<n;d++)M[d]=Math.max(0,y[d]-g[d]);let w=xt(y,e,e,{refineWithin:Math.max(l,o)*2+8});if(o>0.5)for(let d=0;d<n;d++){if(y[d]<=0)continue;let L=Math.min(y[d],Math.max(0,Math.min(1,o+0.5-w[d])));if(L<=0)continue;let E=1-L;f[d]=Math.max(f[d],L),c[d]*=E,u[d]*=E,m[d]*=E,M[d]*=E,p[d]=Math.max(p[d],L),A[d]*=E,v[d]*=E,x[d]*=E}let k=new Float32Array(n),N=!1;for(let d=0;d<n;d++)if(k[d]=Math.min(1,f[d]+c[d]),!N&&u[d]>0)N=!0;let I=ct(k,e,e,e*0.16),b=N?ft(ct(u,e,e,a*1.5),u,e,e,Math.max(1,a*0.3)):new Float32Array(n),R=ft(rn(I,k,f,e,s),k,e,e,3*e/512),T=[];for(let d=0;d<n;d++)if(f[d]>0.5&&I[d]>0.75*R[d]&&R[d]>0.5)T.push(R[d]);let P=T.length>8?tn(T):0,B=P>0?ut*P/e/Math.max(0.05,1-h):1/0,q=Math.max(r.depth*0.2,Math.min(r.depth,B)),te=P>0?q*e*Math.max(0.05,1-h)/ut:1/0,C=new Float32Array(n),xe=0;for(let d=0;d<n;d++){if(y[d]<=0)continue;xe+=y[d];let L=w[d]<=0?0:ht(w[d]/l,Ue.round),E=h*L,X=k[d],H=u[d],de=m[d]+M[d],Y=X+H+de;if(Y<0.0001){C[d]=E;continue}let Oe=de*E;if(X>0){let K=Math.min(1,f[d]/Math.max(X,0.0001)),me=Math.max(0.75,R[d]),Bt=Math.max(0.75,K*me+(1-K)*Math.min(s,me)),Dt=I[d]/Bt,zt=K*Math.min(1,me/te)+(1-K);Oe+=X*(E+(1-E)*zt*ht(Dt,i))}if(H>0){let K=Math.min(1,b[d]/a),me=1-(1-K)*(1-K);Oe+=H*(E+L*(r.enamelLevel+r.enamelDome*me))}C[d]=Oe/Y}let De=e/512;C=Mt(C,e,e,r.smoothing*De);let W=Ie(C,e,e,Math.max(1,e*0.008)),Me=Ie(C,e,e,Math.max(2,e*0.03)),D=new Float32Array(n*4),ue=new Float32Array(n);for(let d=0;d<e;d++)for(let L=0;L<e;L++){let E=d*e+L,X=(C[L<e-1?E+1:E]-C[L>0?E-1:E])*0.5,H=(C[d<e-1?E+e:E]-C[d>0?E-e:E])*0.5;D[E*4]=C[E],D[E*4+1]=X,D[E*4+2]=H,D[E*4+3]=w[E],ue[E]=Math.min(1,Math.max(0,W[E]-C[E])*2.2+Math.max(0,Me[E]-C[E])*1.1)}let O=new Uint8Array(n*4),he=new Float32Array(n),tt=0;for(let d=0;d<n;d++){let L=t.albedo[d*4+3]>=128;if(he[d]=L?0:Z,L)tt++}let ze=tt>0?yt(he,e,e):null;for(let d=0;d<n;d++){let L=t.albedo[d*4+3]>=128||!ze?d:ze[d];if(ze||t.albedo[d*4+3]>0)O[d*4]=t.albedo[L*4],O[d*4+1]=t.albedo[L*4+1],O[d*4+2]=t.albedo[L*4+2];else O[d*4]=O[d*4+1]=O[d*4+2]=255;O[d*4+3]=Math.round(ue[d]*255)}let ne=new Uint8Array(n*4);for(let d=0;d<n;d++){let L=p[d],E=A[d],X=v[d]+M[d],H=x[d],de=L+E+X+H;if(de>0.001){let Y=255/de;ne[d*4]=Math.round(L*Y),ne[d*4+1]=Math.round(E*Y),ne[d*4+2]=Math.round(X*Y),ne[d*4+3]=Math.round(H*Y)}else if(y[d]>0)ne[d*4+2]=255}return{size:e,surface:D,albedo:O,weights:ne,heightScale:q,coverage:xe/n}}var Ce={neutral:0,aces:1,agx:2,none:3},Le={circular:0,radial:1,horizontal:2,vertical:3},Be=`
const float PI = 3.14159265359;

// Equirectangular mapping. u = 0.5 looks along +z (towards the viewer), v = 0 is straight up.
vec2 dirToUv(vec3 d, float rotation) {
  float u = atan(d.x, d.z) * (0.5 / PI) + 0.5 + rotation;
  float v = acos(clamp(d.y, -1.0, 1.0)) / PI;
  return vec2(u, v);
}

vec3 uvToDir(vec2 uv) {
  float phi = (uv.x - 0.5) * 2.0 * PI;
  float theta = uv.y * PI;
  return vec3(sin(theta) * sin(phi), cos(theta), sin(theta) * cos(phi));
}
`,Ve=`#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`,j=8,sn=`#version 300 es
precision highp float;
${Be}
uniform vec2 uSize;
uniform vec3 uTop;
uniform vec3 uHorizon;
uniform vec3 uBottom;
uniform int uLightCount;
uniform vec3 uLightDir[${j}];
uniform vec3 uLightColor[${j}];
uniform vec4 uLightShape[${j}]; // tan(half width), tan(half height), softness, circle?
uniform float uScale;
out vec4 outColor;

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 d = uvToDir(uv);
  vec3 col = d.y > 0.0
    ? mix(uHorizon, uTop, pow(d.y, 0.55))
    : mix(uHorizon, uBottom, pow(-d.y, 0.4));
  for (int i = 0; i < ${j}; i++) {
    if (i >= uLightCount) break;
    vec3 c = uLightDir[i];
    float cd = dot(d, c);
    if (cd <= 0.02) continue;
    vec3 up = abs(c.y) > 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
    vec3 right = normalize(cross(up, c));
    vec3 upv = cross(c, right);
    vec2 p = vec2(dot(d, right), dot(d, upv)) / cd;
    vec4 s = uLightShape[i];
    float soft = clamp(s.z, 0.02, 1.0);
    float e;
    if (s.w > 0.5) {
      e = length(p) / s.x;
    } else {
      vec2 q = abs(p) / s.xy;
      e = pow(pow(q.x, 8.0) + pow(q.y, 8.0), 0.125);
    }
    float m = 1.0 - smoothstep(1.0 - soft, 1.0, e);
    col += uLightColor[i] * m;
  }
  outColor = vec4(col * uScale, 1.0);
}
`,wt=`
vec2 hammersley(int i, int n) {
  uint b = uint(i);
  b = (b << 16u) | (b >> 16u);
  b = ((b & 0x55555555u) << 1u) | ((b & 0xAAAAAAAAu) >> 1u);
  b = ((b & 0x33333333u) << 2u) | ((b & 0xCCCCCCCCu) >> 2u);
  b = ((b & 0x0F0F0F0Fu) << 4u) | ((b & 0xF0F0F0F0u) >> 4u);
  b = ((b & 0x00FF00FFu) << 8u) | ((b & 0xFF00FF00u) >> 8u);
  return vec2(float(i) / float(n), float(b) * 2.3283064365386963e-10);
}

mat3 tangentFrame(vec3 n) {
  vec3 up = abs(n.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 t = normalize(cross(up, n));
  return mat3(t, cross(n, t), n);
}
`,an=`#version 300 es
precision highp float;
${Be}
${wt}
uniform sampler2D uSrc;
uniform vec2 uSize;
uniform float uRoughness;
uniform float uTexelSolidAngle;
out vec4 outColor;
const int SAMPLES = 256;

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  // The mirror level is a resample, not a convolution. Preserve crisp studio
  // cards and skip 256 identical GGX samples over the largest mip level.
  if (uRoughness <= 0.001) {
    outColor = vec4(textureLod(uSrc, uv, 0.0).rgb, 1.0);
    return;
  }
  vec3 N = uvToDir(uv);
  float a = max(uRoughness * uRoughness, 1e-4);
  float a2 = a * a;
  mat3 tbn = tangentFrame(N);
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int i = 0; i < SAMPLES; i++) {
    vec2 xi = hammersley(i, SAMPLES);
    float phi = 2.0 * PI * xi.x;
    float cosT = sqrt((1.0 - xi.y) / (1.0 + (a2 - 1.0) * xi.y));
    float sinT = sqrt(1.0 - cosT * cosT);
    vec3 H = tbn * vec3(cos(phi) * sinT, sin(phi) * sinT, cosT);
    float NdH = dot(N, H);
    vec3 L = 2.0 * NdH * H - N;
    float NdL = dot(N, L);
    if (NdL > 0.0) {
      float d = NdH * NdH * (a2 - 1.0) + 1.0;
      float D = a2 / (PI * d * d);
      float pdf = D * 0.25;
      float saSample = 1.0 / (float(SAMPLES) * pdf + 1e-5);
      float lod = max(0.5 * log2(saSample / uTexelSolidAngle) + 1.0, 0.0);
      sum += textureLod(uSrc, dirToUv(L, 0.0), lod).rgb * NdL;
      wsum += NdL;
    }
  }
  outColor = vec4(sum / max(wsum, 1e-4), 1.0);
}
`,ln=`#version 300 es
precision highp float;
${Be}
${wt}
uniform sampler2D uSrc;
uniform vec2 uSize;
uniform float uTexelSolidAngle;
out vec4 outColor;
const int SAMPLES = 512;

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 N = uvToDir(uv);
  mat3 tbn = tangentFrame(N);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < SAMPLES; i++) {
    vec2 xi = hammersley(i, SAMPLES);
    float phi = 2.0 * PI * xi.x;
    float cosT = sqrt(1.0 - xi.y);
    float sinT = sqrt(xi.y);
    vec3 L = tbn * vec3(cos(phi) * sinT, sin(phi) * sinT, cosT);
    float pdf = cosT / PI;
    float saSample = 1.0 / (float(SAMPLES) * pdf + 1e-5);
    float lod = max(0.5 * log2(saSample / uTexelSolidAngle) + 1.0, 0.0);
    sum += textureLod(uSrc, dirToUv(L, 0.0), lod).rgb;
  }
  outColor = vec4(sum / float(SAMPLES), 1.0);
}
`,cn=`#version 300 es
precision highp float;
layout(location = 0) in vec2 aUv;
layout(location = 1) in float aLip;
uniform sampler2D uSurface;
uniform mat4 uModel;
uniform mat4 uViewProj;
uniform float uDepth;
uniform float uThickness;
uniform float uEdgeTexels;
uniform float uSide;
out vec2 vUv;
out vec3 vWorld;
out vec3 vLocal;

float roundProfile(float t) {
  float u = 1.0 - clamp(t, 0.0, 1.0);
  return sqrt(max(0.0, 1.0 - u * u));
}

void main() {
  vec4 s = textureLod(uSurface, aUv, 0.0);
  float side = uSide == 0.0 ? aLip : uSide;
  float z = side > 0.0 ? s.r * uDepth : -uThickness * roundProfile(max(s.a, 0.0) / uEdgeTexels);
  vec3 p = vec3(aUv.x - 0.5, 0.5 - aUv.y, z);
  vec4 w = uModel * vec4(p, 1.0);
  vUv = aUv;
  vWorld = w.xyz;
  vLocal = p;
  gl_Position = uViewProj * w;
}
`,fn=`#version 300 es
precision highp float;
${Be}
in vec2 vUv;
in vec3 vWorld;
in vec3 vLocal;

uniform sampler2D uSurface;
uniform sampler2D uAlbedo;
uniform sampler2D uWeights;
uniform sampler2D uEnvSpec;
uniform sampler2D uEnvIrr;
uniform float uEnvMaxLod;
uniform float uEnvRotation;
uniform float uEnvScale;

uniform vec4 uMatColor[4]; // linear rgb, useSvgColor
uniform vec4 uMatA[4];     // metalness, roughness, clearcoat, clearcoat roughness
uniform vec4 uMatB[4];     // dielectric f0, iridescence, film thickness (nm), flakes
uniform vec4 uMatC[4];     // brushed, brush direction, flake scale, emissive

uniform mat3 uNormalMatrix;
uniform vec3 uCamPos;
uniform float uMapSize;
uniform float uPixelScale;
uniform float uDepth;
uniform float uThickness;
uniform float uEdgeTexels;
uniform float uAo;
uniform float uExposure;
uniform float uSide;
uniform int uToneMap;
uniform float uLocked;
uniform vec3 uLockedColor;
uniform float uShine;

out vec4 outColor;

vec3 envSpec(vec3 dir, float roughness) {
  return textureLod(uEnvSpec, dirToUv(dir, uEnvRotation), roughness * uEnvMaxLod).rgb * uEnvScale;
}

vec3 envIrr(vec3 dir) {
  return textureLod(uEnvIrr, dirToUv(dir, uEnvRotation), 0.0).rgb * uEnvScale;
}

// Karis' analytic approximation of the split-sum BRDF integral.
vec2 envBRDF(float roughness, float NdV) {
  const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = roughness * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * NdV)) * r.x + r.y;
  return vec2(-1.04, 1.04) * a004 + r.zw;
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 hash32(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}

float noise1(float x) {
  float i = floor(x);
  float f = fract(x);
  float a = hash12(vec2(i, 17.0));
  float b = hash12(vec2(i + 1.0, 17.0));
  return mix(a, b, f * f * (3.0 - 2.0 * f));
}

// Thin-film interference tint (cheap spectral approximation).
vec3 thinFilm(float cosTheta, float thicknessNm) {
  float n = 1.4;
  float cosT = sqrt(max(0.0, 1.0 - (1.0 - cosTheta * cosTheta) / (n * n)));
  float opd = 2.0 * n * thicknessNm * cosT;
  vec3 phase = 2.0 * PI * opd / vec3(650.0, 532.0, 450.0);
  return 0.5 + 0.5 * cos(phase);
}

vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

// Khronos PBR Neutral: keeps base colours faithful, rolls off highlights.
vec3 toneNeutral(vec3 color) {
  const float startCompression = 0.8 - 0.04;
  const float desaturation = 0.15;
  float x = min(color.r, min(color.g, color.b));
  float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) return color;
  const float d = 1.0 - startCompression;
  float newPeak = 1.0 - d * d / (peak + d - startCompression);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}

vec3 toneAces(vec3 x) {
  x *= 0.6;
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec3 toneAgx(vec3 v) {
  const mat3 m = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051,
                      0.0784335999999992, 0.878468636469772, 0.0784336,
                      0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 mi = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438,
                       -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
                       -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  const float minEv = -12.47393;
  const float maxEv = 4.026069;
  v = m * v;
  v = clamp(log2(max(v, 1e-10)), minEv, maxEv);
  v = (v - minEv) / (maxEv - minEv);
  vec3 v2 = v * v;
  vec3 v4 = v2 * v2;
  v = 15.5 * v4 * v2 - 40.14 * v4 * v + 31.96 * v4 - 6.868 * v2 * v + 0.4298 * v2 + 0.1191 * v - 0.00232;
  v = mi * v;
  return pow(max(v, 0.0), vec3(2.2));
}

vec3 toneMap(vec3 c) {
  if (uToneMap == ${Ce.neutral}) return toneNeutral(c);
  if (uToneMap == ${Ce.aces}) return toneAces(c);
  if (uToneMap == ${Ce.agx}) return toneAgx(c);
  return c;
}

void main() {
  vec4 s = texture(uSurface, vUv);
  float sd = s.a;
  // The contour mesh supplies silhouette coverage through MSAA. A second
  // distance-field alpha cut would expose cracks at the front/back seam, so the badge is opaque.

  vec4 w = texture(uWeights, vUv);
  w /= max(w.r + w.g + w.b + w.a, 1e-4);

  if (uLocked > 0.5) {
    float line = clamp(w.r + w.a, 0.0, 1.0);
    if (line <= 0.001) discard;
    outColor = vec4(linearToSrgb(uLockedColor) * line, line);
    return;
  }

  vec3 nLocal;
  if (uSide > 0.0) {
    float k = uDepth * uMapSize;
    nLocal = normalize(vec3(-s.g * k, s.b * k, 1.0));
  } else {
    // Flat back with the same rounded edge as the front.
    float texel = 1.0 / uMapSize;
    float sx = texture(uSurface, vUv + vec2(texel, 0.0)).a - texture(uSurface, vUv - vec2(texel, 0.0)).a;
    float sy = texture(uSurface, vUv + vec2(0.0, texel)).a - texture(uSurface, vUv - vec2(0.0, texel)).a;
    float t = clamp(sd / uEdgeTexels, 0.0, 1.0);
    float u = 1.0 - t;
    float dp = t < 1.0 ? u / max(sqrt(max(1.0 - u * u, 1e-4)), 0.05) : 0.0;
    float k = uThickness * dp / uEdgeTexels * uMapSize * 0.5;
    nLocal = uSide == 0.0 ? normalize(vec3(-sx, sy, 0.0)) : normalize(vec3(-k * sx, k * sy, -1.0));
    w = vec4(1.0, 0.0, 0.0, 0.0);
  }
  vec3 N = normalize(uNormalMatrix * nLocal);
  vec3 V = normalize(uCamPos - vWorld);

  vec4 albedo = texture(uAlbedo, vUv);
  vec3 svg = albedo.rgb; // sRGB texture: already linear
  float cavity = uSide > 0.0 ? albedo.a : 0.0;

  vec3 baseColor = vec3(0.0);
  vec4 A = vec4(0.0);
  vec4 B = vec4(0.0);
  vec4 C = vec4(0.0);
  float brushDir = 0.0;
  float brushBest = -1.0;
  for (int i = 0; i < 4; i++) {
    float wi = w[i];
    baseColor += wi * mix(uMatColor[i].rgb, svg, uMatColor[i].a);
    A += wi * uMatA[i];
    B += wi * uMatB[i];
    C += wi * uMatC[i];
    float bw = wi * uMatC[i].x;
    if (bw > brushBest) {
      brushBest = bw;
      brushDir = uMatC[i].y;
    }
  }
  float metalness = clamp(A.x, 0.0, 1.0);
  float roughness = clamp(A.y, 0.02, 1.0);
  float clearcoat = clamp(A.z, 0.0, 1.0);
  float ccRoughness = clamp(A.w, 0.02, 1.0);
  float f0d = B.x;
  float irid = B.y;
  float filmNm = B.z;
  float flakes = B.w;
  float brushed = C.x;
  if (uSide < 0.0) {
    // The back plate gets a lathe-turned finish.
    brushed = max(brushed, 0.55);
    brushDir = 0.0;
  }
  float flakeScale = max(C.z, 1.0);
  float emissive = C.w;

  // Brushed metal: streaky normal perturbation along the brushing direction.
  vec3 Nb = N;
  if (brushed > 0.001) {
    vec2 p = vLocal.xy;
    float coord;
    vec2 across;
    if (brushDir < ${Le.circular+0.5}) { coord = length(p) * 700.0; across = normalize(p + 1e-5); }
    else if (brushDir < ${Le.radial+0.5}) { coord = atan(p.y, p.x) * 160.0; across = normalize(vec2(-p.y, p.x) + 1e-5); }
    else if (brushDir < ${Le.horizontal+0.5}) { coord = p.y * 700.0; across = vec2(0.0, 1.0); }
    else { coord = p.x * 700.0; across = vec2(1.0, 0.0); }
    // Streaks finer than a pixel would alias into moiré; fade them and let roughness carry the look.
    float footprint = fwidth(coord) * uPixelScale;
    float n = (noise1(coord) - 0.5) * clamp(1.4 - footprint * 0.9, 0.0, 1.0)
            + 0.5 * (noise1(coord * 3.7 + 11.0) - 0.5) * clamp(1.4 - footprint * 3.3, 0.0, 1.0);
    Nb = normalize(N + uNormalMatrix * vec3(across * n * 0.22 * brushed, 0.0));
    roughness = mix(roughness, min(1.0, roughness + 0.12), brushed);
  }

  float NdV = clamp(dot(Nb, V), 1e-4, 1.0);
  // Resolve normal detail below a pixel into roughness instead of sparkling
  // pinprick highlights. This uses derivatives, with no additional map reads.
  vec3 dx = dFdx(N) * uPixelScale;
  vec3 dy = dFdy(N) * uPixelScale;
  float variance = min(0.15 * (dot(dx, dx) + dot(dy, dy)), 0.025);
  roughness = sqrt(clamp(roughness * roughness + variance, 0.0004, 1.0));
  ccRoughness = sqrt(clamp(ccRoughness * ccRoughness + variance, 0.0004, 1.0));

  vec3 F0 = mix(vec3(f0d), baseColor, metalness);
  if (irid > 0.001) {
    vec3 film = thinFilm(NdV, filmNm);
    F0 = mix(F0, mix(film, film * baseColor * 1.6, metalness * 0.5), irid);
  }
  vec2 ab = envBRDF(roughness, NdV);
  vec3 FssEss = F0 * ab.x + ab.y;
  float Ems = 1.0 - (ab.x + ab.y);
  vec3 Favg = F0 + (1.0 - F0) / 21.0;
  vec3 Fms = FssEss * Favg / (1.0 - Ems * Favg);
  vec3 specWeight = FssEss + Fms * Ems;

  float ao = 1.0 - uAo * cavity;
  float specAo = mix(1.0, ao, 0.65);
  vec3 R = reflect(-V, Nb);
  vec3 irradiance = envIrr(Nb);
  vec3 diffuse = baseColor * (1.0 - metalness) * (1.0 - specWeight) * irradiance * ao;
  // Multiple scattering is broad, so it follows irradiance rather than the
  // sharp reflected softbox. Reuse the diffuse lookup already in this pass.
  vec3 color = diffuse + envSpec(R, roughness) * FssEss * specAo
             + irradiance * Fms * Ems * ao;

  // Metallic flakes: each cell reflects the environment at its own random angle.
  if (flakes > 0.001) {
    vec2 cuv = vUv * flakeScale;
    vec2 cell = floor(cuv);
    vec3 rnd = hash32(cell);
    vec2 f = fract(cuv) - 0.5 - (rnd.xy - 0.5) * 0.4;
    float footprint = max(fwidth(cuv.x), fwidth(cuv.y)) * uPixelScale;
    float edge = max(0.025, footprint * 0.35);
    float mask = (1.0 - smoothstep(0.23 - edge, 0.23 + edge, length(f))) * step(0.3, rnd.z);
    // Unresolved flakes become the average coverage, avoiding crawling pixels.
    float resolved = 1.0 - smoothstep(0.6, 1.8, footprint);
    mask = mix(0.116, mask, resolved);
    vec3 fn = normalize(Nb + uNormalMatrix * vec3((rnd.xy - 0.5) * 1.3 * resolved, 0.0));
    vec3 fr = reflect(-V, fn);
    vec3 flakeColor = envSpec(fr, mix(max(roughness, 0.25), 0.06, resolved)) * mix(vec3(0.85), baseColor, 0.55) * specAo;
    color = mix(color, flakeColor, mask * clamp(flakes, 0.0, 1.0));
  }

  // Clear-coat layer (uses the unperturbed normal).
  if (clearcoat > 0.001) {
    float NdVc = clamp(dot(N, V), 1e-4, 1.0);
    float Fc = 0.04 + 0.96 * pow(1.0 - NdVc, 5.0);
    vec2 abc = envBRDF(ccRoughness, NdVc);
    vec3 cc = envSpec(reflect(-V, N), ccRoughness) * (0.04 * abc.x + abc.y);
    float transmission = 1.0 - clearcoat * Fc;
    color = color * transmission * transmission + clearcoat * cc * specAo;
  }

  color += baseColor * emissive;

  // Optional travelling glint across the face.
  if (uShine > 0.0) {
    float band = dot(vLocal.xy, normalize(vec2(1.0, 0.6))) - (uShine * 2.6 - 1.3);
    color += exp(-band * band * 90.0) * 0.9 * specWeight;
  }

  color = toneMap(color * uExposure);
  color = linearToSrgb(color);
  color += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  outColor = vec4(color, 1.0);
}
`,un=`#version 300 es
precision highp float;
layout(location = 0) in vec2 aUv;
uniform mat4 uModel;
uniform mat4 uViewProj;
uniform float uZ;
uniform float uOffset;
out vec2 vUv;

void main() {
  vec3 p = vec3(aUv.x - 0.5, 0.5 - aUv.y, uZ);
  vec4 w = uModel * vec4(p, 1.0);
  w.y -= uOffset;
  vUv = aUv;
  gl_Position = uViewProj * w;
}
`,hn=`#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSurface;
uniform float uOpacity;
uniform float uBlur;
out vec4 outColor;

void main() {
  float sd = texture(uSurface, clamp(vUv, 0.0, 1.0)).a;
  float a = smoothstep(-uBlur, uBlur * 0.5, sd);
  a = a * a * uOpacity;
  if (a <= 0.002) discard;
  outColor = vec4(0.0, 0.0, 0.0, a);
}
`,F={mode:"auto",color:"#ffffff",rim:0.03,outline:"auto",autoOutline:0.012,fillHoles:!0,relief:{depth:0.05,thickness:0.03,floor:0.3,profile:"round",bevel:0.02,edge:0.014,enamelLevel:0.16,enamelDome:0.12,domeWidth:0.05,smoothing:0.9,ao:0.45},exposure:1,toneMapping:"neutral",interaction:"tilt",tiltMax:18,pose:{pitch:-5,yaw:-8,roll:0},idle:"none",lockedColor:"#3a3a3c",shadow:0.35,padding:0.06},ye=160,dn=0.22;function mn(t){if(t==null)return null;let e=typeof t==="string"?{shape:t}:t,r=e.shape??"circle";return{path:e.path??(Object.prototype.hasOwnProperty.call(We,r)?We[r]:We.circle),padding:S(e.padding,dn,0,0.45),innerRing:S(e.innerRing,0,0,0.3),material:e.material??"base"}}function dt(t){let e={...F.relief,...Ye(t.relief??{})},r={prepare:{mode:t.mode??F.mode,color:t.color??F.color,frame:mn(t.frame),outline:t.outline===void 0||t.outline==="auto"?"auto":S(t.outline,0,0,0.3)},params:{depth:S(e.depth,F.relief.depth,0.001,0.5),rim:S(t.rim,F.rim,0,0.3),fillHoles:t.fillHoles??F.fillHoles,floor:S(e.floor,F.relief.floor,0,0.95),profile:Ue[e.profile]??0,bevel:S(e.bevel,F.relief.bevel,0.001,0.5),edge:S(e.edge,F.relief.edge,0.001,0.2),enamelLevel:S(e.enamelLevel,F.relief.enamelLevel,0,1),enamelDome:S(e.enamelDome,F.relief.enamelDome,-1,1),domeWidth:S(e.domeWidth,F.relief.domeWidth,0.001,0.5),smoothing:S(e.smoothing,F.relief.smoothing,0,8)}},n={materials:[Ae(t.metal,"metal"),Ae(t.enamel,"enamel"),Ae(t.base,"base"),Ae(t.accent,"accent")],environment:jt(t.environment),envRotation:S(t.environmentRotation,0)%360*Math.PI/180,thickness:S(e.thickness,F.relief.thickness,0,0.5),edge:r.params.edge,ao:S(e.ao,F.relief.ao,0,1),exposure:S(t.exposure,F.exposure,0,16),toneMapping:Ce[t.toneMapping??F.toneMapping]??0,interaction:t.interaction??F.interaction,tiltMax:S(t.tiltMax,F.tiltMax,0,80),pose:{pitch:S(t.pose?.pitch,F.pose.pitch,-89,89),yaw:S(t.pose?.yaw,F.pose.yaw,-180,180),roll:S(t.pose?.roll,F.pose.roll,-180,180)},idle:t.idle??F.idle,locked:!!t.locked,lockedColor:t.lockedColor??F.lockedColor,shadow:S(t.shadow,F.shadow,0,1),padding:S(t.padding,F.padding,0,0.4)},i=typeof t.quality!=="number"||!Number.isFinite(t.quality)?"auto":G(Math.round(t.quality),64,2048);return{bake:r,bakeKey:ce(r),render:n,renderKey:ce(n),quality:i}}var z;function vn(t){if(z===void 0)z=typeof document<"u"?document.createElement("canvas").getContext("2d"):null;if(!z)return null;z.fillStyle="#000000",z.fillStyle=t;let e=String(z.fillStyle);z.fillStyle="#ffffff",z.fillStyle=t;let r=String(z.fillStyle);if(e!==r)return null;if(!/^#|^rgba?\(/i.test(e)){z.clearRect(0,0,1,1),z.fillRect(0,0,1,1);let n=z.getImageData(0,0,1,1).data;return`rgb(${n[0]},${n[1]},${n[2]})`}return e}function pn(t,e=[1,1,1]){if(!t)return e;let r=t.trim(),n=/^#|^rgba?\(/i.test(r)?r:vn(r);if(!n)return e;if(r=n,r[0]==="#"){let o=r.slice(1);if(!/^(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(o))return e;if(o.length===3||o.length===4)o=[...o.slice(0,3)].map((s)=>s+s).join("");if(o.length>=6){let s=parseInt(o.slice(0,6),16);if(!Number.isNaN(s))return[(s>>16&255)/255,(s>>8&255)/255,(s&255)/255]}return e}let i=r.match(/rgba?\(([^)]+)\)/i);if(i){let s=i[1].split(/[\s,/]+/).filter(Boolean).slice(0,3).map((l)=>l.endsWith("%")?parseFloat(l)/100:parseFloat(l)/255);if(s.length===3&&s.every((l)=>Number.isFinite(l)))return s.map((l)=>Math.max(0,Math.min(1,l)))}return e}function Pe(t){return t<=0.04045?t/12.92:Math.pow((t+0.055)/1.055,2.4)}function se(t,e){let[r,n,i]=pn(t,e);return[Pe(r),Pe(n),Pe(i)]}var gn='"use strict";(()=>{function Pn(a){return{f:new Float64Array(a),z:new Float64Array(a+1),v:new Int32Array(a)}}function tn(a,n,e,t,c,f){let{f:u,z:b,v:o}=c,l=0;for(;l<t&&a[n+l*e]>=1e20;)l++;if(l===t){if(f)for(let r=0;r<t;r++)f[n+r*e]=r;return}o[0]=l,b[0]=-1e20,b[1]=1e20,u[l]=a[n+l*e];for(let r=l+1,m=0;r<t;r++){let y=a[n+r*e];if(y>=1e20)continue;u[r]=y;let F=r*r,p;do{let M=o[m];p=(u[r]-u[M]+F-M*M)/(r-M)/2}while(p<=b[m]&&--m>-1);m++,o[m]=r,b[m]=p,b[m+1]=1e20}for(let r=0,m=0;r<t;r++){for(;b[m+1]<r;)m++;let y=o[m],F=r-y;a[n+r*e]=u[y]+F*F,f&&(f[n+r*e]=y)}}function un(a,n,e,t){for(let c=0;c<t;c+=32)for(let f=0;f<e;f+=32){let u=Math.min(c+32,t),b=Math.min(f+32,e);for(let o=c;o<u;o++)for(let l=f;l<b;l++)n[l*t+o]=a[o*e+l]}}function on(a,n,e){let t=Pn(Math.max(n,e)),c=new Int32Array(n*e),f=new Int32Array(n*e),u=n>=512&&e>=512;if(u){let o=new Float32Array(n*e);un(a,o,n,e);for(let l=0;l<n;l++)tn(o,l*e,1,e,t,c);un(o,a,e,n)}else for(let o=0;o<n;o++)tn(a,o,n,e,t,c);for(let o=0;o<e;o++)tn(a,o*n,1,n,t,f);let b=f;for(let o=0;o<e;o++){let l=o*n;for(let r=0;r<n;r++){let m=f[l+r],y=c[u?m*e+o:l+m];b[l+r]=y*n+m}}return b}function dn(a,n,e){let t=Math.abs(a),c=Math.abs(n);if(t<c){let u=t;t=c,c=u}if(c<1e-6)return .5-e;let f=.5*c/t;return e<f?.5*(t+c)-Math.sqrt(2*t*c*e):e<1-f?(.5-e)*t:-.5*(t+c)+Math.sqrt(2*t*c*(1-e))}function en(a,n,e,t={}){let c=t.insideOnly??!1,f=(t.refineWithin??1/0)**2,u=Math.min(f,2304),b=n*e,o=new Float32Array(b),l=new Float32Array(b),r=new Float32Array(b),m=new Float32Array(b),y=new Float32Array(b),F=new Uint8Array(b),p=0,M=(i,d)=>a[(d<0?0:d>=e?e-1:d)*n+(i<0?0:i>=n?n-1:i)];for(let i=0;i<e;i++){let d=i>0&&i<e-1;for(let x=0;x<n;x++){let k=i*n+x,B=a[k],O;if(B>0&&B<1)O=!0;else if(d&&x>0&&x<n-1){let D=a[k-1],R=a[k+1],W=a[k-n],X=a[k+n];O=B<=0?D>=1||R>=1||W>=1||X>=1:D<=0||R<=0||W<=0||X<=0}else O=B<=0?Math.max(M(x-1,i),M(x+1,i),M(x,i-1),M(x,i+1))>=1:Math.min(M(x-1,i),M(x+1,i),M(x,i-1),M(x,i+1))<=0;if(!O){o[k]=1e20;continue}o[k]=0,F[k]=1,p++;let N=M(x+1,i-1)+2*M(x+1,i)+M(x+1,i+1)-M(x-1,i-1)-2*M(x-1,i)-M(x-1,i+1),S=M(x-1,i+1)+2*M(x,i+1)+M(x+1,i+1)-M(x-1,i-1)-2*M(x,i-1)-M(x+1,i-1),U=Math.hypot(N,S);if(U>1e-4){let D=N/U,R=S/U;m[k]=D,y[k]=R;let W=dn(D,R,B);l[k]=x+D*W,r[k]=i+R*W}else l[k]=x,r[k]=i}}let I=new Float32Array(b);if(p===0){let i=a[0]>=.5?n+e:-(n+e);return I.fill(i),I}let G=on(o,n,e);for(let i=0;i<e;i++)for(let d=0;d<n;d++){let x=i*n+d;if(c&&a[x]<=0)continue;let k=G[x];if(o[x]>f){let H=Math.sqrt(o[x]);I[x]=a[x]>=.5?H:-H;continue}let B=o[x]<u?2:1,O=k%n,N=(k-O)/n,S=k,U=1/0,D=Math.max(0,O-B),R=Math.min(n-1,O+B),W=Math.min(e-1,N+B);for(let H=Math.max(0,N-B);H<=W;H++){let $=H*n;for(let w=$+D;w<=$+R;w++){if(!F[w])continue;let _=d-l[w],C=i-r[w],j=_*_+C*C;j<U&&(U=j,S=w)}}let X=d-l[S],z=i-r[S],q=Math.sqrt(U),Z=X*m[S]+z*y[S],g=q<1.5&&(m[S]!==0||y[S]!==0)?Z>=0:a[x]>=.5;I[x]=g?q:-q}return I}function rn(a,n,e,t){let c=en(a,n,e,{insideOnly:!0,refineWithin:t});for(let f=0;f<c.length;f++)c[f]=a[f]>0?Math.max(0,c[f]):0;return c}function an(a,n,e,t){if(t<=.01)return a.slice();let c=Math.max(1,Math.ceil(t*3)),f=new Float32Array(c*2+1),u=0;for(let r=-c;r<=c;r++){let m=Math.exp(-r*r/(2*t*t));f[r+c]=m,u+=m}for(let r=0;r<f.length;r++)f[r]/=u;let b=new Float32Array(n*e),o=new Float32Array(n*e),l=f.length;for(let r=0;r<e;r++){let m=r*n;for(let y=0;y<n;y++){let F=0;if(y>=c&&y<n-c){let p=m+y-c;for(let M=0;M<l;M++)F+=a[p+M]*f[M]}else for(let p=-c;p<=c;p++){let M=y+p<0?0:y+p>=n?n-1:y+p;F+=a[m+M]*f[p+c]}b[m+y]=F}}for(let r=-c;r<=c;r++){let m=f[r+c];for(let y=0;y<e;y++){let p=(y+r<0?0:y+r>=e?e-1:y+r)*n,M=y*n;for(let I=0;I<n;I++)o[M+I]+=b[p+I]*m}}return o}function In(a,n,e,t,c,f,u){let b=1/(2*u+1);for(let o=0;o<f;o++){let l=o*c,r=a[l]*(u+1);for(let m=1;m<=u;m++)r+=a[l+Math.min(m,c-1)];for(let m=0;m<c;m++){e[l+m]=r*b;let y=a[l+Math.min(m+u+1,c-1)],F=a[l+Math.max(m-u,0)];r+=y-F}}for(let o=0;o<c;o++)t[o]=e[o]*(u+1);for(let o=1;o<=u;o++){let l=Math.min(o,f-1)*c;for(let r=0;r<c;r++)t[r]+=e[l+r]}for(let o=0;o<f;o++){let l=o*c,r=Math.min(o+u+1,f-1)*c,m=Math.max(o-u,0)*c;for(let y=0;y<c;y++)n[l+y]=t[y]*b,t[y]+=e[r+y]-e[m+y]}}function V(a,n,e,t){if(t<2)return an(a,n,e,t);let c=3,f=Math.sqrt(12*t*t/c+1),u=Math.floor(f);u%2===0&&u--;let b=u+2,o=Math.round((12*t*t-c*u*u-4*c*u-3*c)/(-4*u-4)),l=a,r=new Float32Array(n*e),m=new Float32Array(n*e),y=new Float32Array(n*e),F=new Float64Array(n);for(let p=0;p<c;p++){let M=p<o?u:b;In(l,r,y,F,n,e,M-1>>1);let I=l;l=r,r=p===0?m:I}return l}function sn(a,n,e,t,c){let f=e*t,u=new Float32Array(f);for(let r=0;r<f;r++)u[r]=a[r]*n[r];let b=V(u,e,t,c),o=V(n,e,t,c),l=new Float32Array(f);for(let r=0;r<f;r++)l[r]=o[r]>1e-4?b[r]/o[r]:a[r];return l}function mn(a,n,e,t,c){t=t<0?0:t>n-1?n-1:t,c=c<0?0:c>e-1?e-1:c;let f=Math.floor(t),u=Math.floor(c),b=f+1<n?f+1:f,o=u+1<e?u+1:u,l=t-f,r=c-u,m=a[u*n+f],y=a[u*n+b],F=a[o*n+f],p=a[o*n+b];return(m+(y-m)*l)*(1-r)+(F+(p-F)*l)*r}var Bn={roles:["wire","raised","inset"],slotsA:["flat","accent","base"],slotsB:["metal","enamel"]};function yn(a,n){return Bn[a].indexOf(n)}function bn(a){let n=a.length>>1,e=0,t=a.length-1;for(;e<t;){let c=a[e],f=a[e+t>>1],u=a[t],b=c<f?f<u?f:Math.max(c,u):c<u?c:Math.max(f,u),o=e,l=e,r=t;for(;l<=r;){let m=a[l];m<b?(a[l++]=a[o],a[o++]=m):m>b?(a[l]=a[r],a[r--]=m):l++}if(n<o)t=o-1;else if(n>r)e=r+1;else return b}return a[n]}var xn=.6,cn={round:0,soft:1,chamfer:2};function Mn(a,n){if(a<=0)return 0;if(a>=1)return 1;if(n===cn.round){let e=1-a;return Math.sqrt(1-e*e)}return n===cn.soft?Math.sin(a*Math.PI/2):a}function L(a,n,e){let t=a[n],c=yn(n,e),f=a.size*a.size,u=new Float32Array(f);for(let b=0;b<f;b++)u[b]=t[b*4+c]/255;return u}function Sn(a,n){let e=n*n,t=new Uint8Array(e),c=new Int32Array(e),f=0,u=o=>{!t[o]&&a[o]<.5&&(t[o]=1,c[f++]=o)};for(let o=0;o<n;o++)u(o),u((n-1)*n+o);for(let o=0;o<n;o++)u(o*n),u(o*n+n-1);for(;f>0;){let o=c[--f],l=o%n;l>0&&u(o-1),l<n-1&&u(o+1),o>=n&&u(o-n),o<e-n&&u(o+n)}let b=new Float32Array(e);for(let o=0;o<e;o++){if(t[o]){b[o]=a[o];continue}let l=o%n,r=l>0&&t[o-1]||l<n-1&&t[o+1]||o>=n&&t[o-n]||o<e-n&&t[o+n];b[o]=r?a[o]:1}return b}function On(a,n,e,t,c){let f=t*t,u=new Float32Array(f),b=t*.15,o=.75;for(let l=0;l<t;l++)for(let r=0;r<t;r++){let m=l*t+r;if(n[m]<=.01)continue;let y=a[m],F=e[m]>=n[m]*.5?b:c*1.05,p=(a[r<t-1?m+1:m]-a[r>0?m-1:m])*.5,M=(a[l<t-1?m+t:m]-a[l>0?m-t:m])*.5,I=Math.hypot(p,M);if(I<.2){u[m]=y;continue}let G=p/I*o,i=M/I*o,d=r,x=l,k=y,B=y,O=Math.ceil(F/o)+2;for(let N=0;N<O&&B<F;N++){d+=G,x+=i;let S=mn(a,t,t,d,x);if(S<=k+.001)break;k=S,B=S}u[m]=B}return u}function An(a){let{size:n,params:e}=a,t=n*n,c=e.profile,f=e.rim*n,u=Math.max(1,e.bevel*n),b=Math.max(1,e.edge*n),o=Math.max(1,e.domeWidth*n),l=e.floor,r=L(a,"roles","wire"),m=L(a,"roles","raised"),y=L(a,"roles","inset"),F=L(a,"slotsA","flat"),p=L(a,"slotsA","accent"),M=L(a,"slotsA","base"),I=L(a,"slotsB","metal"),G=L(a,"slotsB","enamel"),i=new Float32Array(t);for(let s=0;s<t;s++)i[s]=Math.min(1,r[s]+m[s]+y[s]+F[s]);let d=e.fillHoles?Sn(i,n):i,x=new Float32Array(t);for(let s=0;s<t;s++)x[s]=Math.max(0,d[s]-i[s]);let k=en(d,n,n,{refineWithin:Math.max(b,f)*2+8});if(f>.5)for(let s=0;s<t;s++){if(d[s]<=0)continue;let P=Math.min(d[s],Math.max(0,Math.min(1,f+.5-k[s])));if(P<=0)continue;let A=1-P;r[s]=Math.max(r[s],P),m[s]*=A,y[s]*=A,F[s]*=A,x[s]*=A,I[s]=Math.max(I[s],P),G[s]*=A,M[s]*=A,p[s]*=A}let B=new Float32Array(t),O=!1;for(let s=0;s<t;s++)B[s]=Math.min(1,r[s]+m[s]),!O&&y[s]>0&&(O=!0);let N=rn(B,n,n,n*.16),S=O?sn(rn(y,n,n,o*1.5),y,n,n,Math.max(1,o*.3)):new Float32Array(t),U=sn(On(N,B,r,n,u),B,n,n,3*n/512),D=[];for(let s=0;s<t;s++)r[s]>.5&&N[s]>.75*U[s]&&U[s]>.5&&D.push(U[s]);let R=D.length>8?bn(D):0,W=R>0?xn*R/n/Math.max(.05,1-l):1/0,X=Math.max(e.depth*.2,Math.min(e.depth,W)),z=R>0?X*n*Math.max(.05,1-l)/xn:1/0,q=new Float32Array(t),Z=0;for(let s=0;s<t;s++){if(d[s]<=0)continue;Z+=d[s];let P=k[s]<=0?0:Mn(k[s]/b,cn.round),A=l*P,E=B[s],v=y[s],J=F[s]+x[s],T=E+v+J;if(T<1e-4){q[s]=A;continue}let nn=J*A;if(E>0){let Y=Math.min(1,r[s]/Math.max(E,1e-4)),Q=Math.max(.75,U[s]),pn=Math.max(.75,Y*Q+(1-Y)*Math.min(u,Q)),Fn=N[s]/pn,kn=Y*Math.min(1,Q/z)+(1-Y);nn+=E*(A+(1-A)*kn*Mn(Fn,c))}if(v>0){let Y=Math.min(1,S[s]/o),Q=1-(1-Y)*(1-Y);nn+=v*(A+P*(e.enamelLevel+e.enamelDome*Q))}q[s]=nn/T}let g=n/512;q=an(q,n,n,e.smoothing*g);let H=V(q,n,n,Math.max(1,n*.008)),$=V(q,n,n,Math.max(2,n*.03)),w=new Float32Array(t*4),_=new Float32Array(t);for(let s=0;s<n;s++)for(let P=0;P<n;P++){let A=s*n+P,E=(q[P<n-1?A+1:A]-q[P>0?A-1:A])*.5,v=(q[s<n-1?A+n:A]-q[s>0?A-n:A])*.5;w[A*4]=q[A],w[A*4+1]=E,w[A*4+2]=v,w[A*4+3]=k[A],_[A]=Math.min(1,Math.max(0,H[A]-q[A])*2.2+Math.max(0,$[A]-q[A])*1.1)}let C=new Uint8Array(t*4),j=new Float32Array(t),fn=0;for(let s=0;s<t;s++){let P=a.albedo[s*4+3]>=128;j[s]=P?0:1e20,P&&fn++}let h=fn>0?on(j,n,n):null;for(let s=0;s<t;s++){let P=a.albedo[s*4+3]>=128||!h?s:h[s];h||a.albedo[s*4+3]>0?(C[s*4]=a.albedo[P*4],C[s*4+1]=a.albedo[P*4+1],C[s*4+2]=a.albedo[P*4+2]):C[s*4]=C[s*4+1]=C[s*4+2]=255,C[s*4+3]=Math.round(_[s]*255)}let K=new Uint8Array(t*4);for(let s=0;s<t;s++){let P=I[s],A=G[s],E=M[s]+x[s],v=p[s],J=P+A+E+v;if(J>.001){let T=255/J;K[s*4]=Math.round(P*T),K[s*4+1]=Math.round(A*T),K[s*4+2]=Math.round(E*T),K[s*4+3]=Math.round(v*T)}else d[s]>0&&(K[s*4+2]=255)}return{size:n,surface:w,albedo:C,weights:K,heightScale:X,coverage:Z/t}}var ln=self;ln.onmessage=a=>{let{id:n,input:e}=a.data;try{let t=An(e);ln.postMessage({id:n,out:t},[t.surface.buffer,t.albedo.buffer,t.weights.buffer])}catch(t){ln.postMessage({id:n,error:t instanceof Error?t.message:String(t)})}};})();\n',bn=3,Q=[],le=null,Et=!1,yn=1;function Tt(t){try{t.resolve(on(t.input))}catch(e){t.reject(e instanceof Error?e:Error(String(e)))}}function Ke(){Et=!0;let t=Q.flatMap((e)=>[...e.jobs.values()]);for(let e of Q)e.worker.terminate();if(Q=[],le)URL.revokeObjectURL(le);le=null,t.forEach(Tt)}function xn(){try{if(!le)le=URL.createObjectURL(new Blob([gn],{type:"text/javascript"}));let t={worker:new Worker(le),jobs:new Map};return t.worker.onmessage=(e)=>{let{id:r,out:n,error:i}=e.data,o=t.jobs.get(r);if(!o)return;if(t.jobs.delete(r),n)o.resolve(n);else o.reject(Error(i??"bake failed"))},t.worker.onerror=(e)=>{e.preventDefault(),Ke()},t}catch{return Ke(),null}}function Mn(){if(Et||typeof Worker>"u"||typeof Blob>"u")return null;let t=Math.min(bn,Math.max(1,(navigator.hardwareConcurrency||2)-1)),e=Q.find((r)=>r.jobs.size===0);if(e)return e;if(Q.length<t){let r=xn();if(r)return Q.push(r),r}return Q.reduce((r,n)=>!r||n.jobs.size<r.jobs.size?n:r,null)}function An(t){return new Promise((e,r)=>{let n={input:t,resolve:e,reject:r},i=Mn();if(!i){setTimeout(()=>Tt(n),0);return}let o=yn++;i.jobs.set(o,n);let s={...t,roles:t.roles.slice(),slotsA:t.slotsA.slice(),slotsB:t.slotsB.slice(),albedo:t.albedo.slice()};try{i.worker.postMessage({id:o,input:s},[s.roles.buffer,s.slotsA.buffer,s.slotsB.buffer,s.albedo.buffer])}catch{Ke()}})}var St=class{constructor(t){this.limits=t,this.entries=new Map,this.bytes=new Map}get(t,e){let r=this.entries.get(t);if(r)return this.entries.delete(t),this.entries.set(t,r),r;let n=e();return n.then((i)=>{if(this.entries.get(t)!==n||!this.limits.sizeOf)return;this.bytes.set(t,this.limits.sizeOf(i)),this.trim()},()=>{if(this.entries.get(t)===n)this.entries.delete(t)}),this.entries.set(t,n),this.trim(),n}trim(){let t=0;for(let r of this.bytes.values())t+=r;let e=this.limits.bytes??1/0;while(this.entries.size>1&&(this.entries.size>this.limits.entries||t>e)){let r=this.entries.keys().next().value;t-=this.bytes.get(r)??0,this.entries.delete(r),this.bytes.delete(r)}}},mt=class{constructor(t,e){this.keepAliveMs=t,this.dispose=e,this.entries=new Map}async acquire(t,e){let r=this.entries.get(t);if(!r){let n={refs:0,promise:e()};n.promise.then((i)=>n.value=i,()=>this.entries.get(t)===n&&this.entries.delete(t)),this.entries.set(t,n),r=n}r.refs++,clearTimeout(r.disposeTimer),r.disposeTimer=void 0;try{return{key:t,value:await r.promise,entry:r}}catch(n){throw r.refs--,n}}release(t){let{key:e,entry:r}=t;if(r.refs--,r.refs>0)return;r.disposeTimer=setTimeout(()=>{if(r.refs>0)return;if(this.entries.get(e)===r)this.entries.delete(e);if(r.value!==void 0)this.dispose(r.value)},this.keepAliveMs)}clear(){this.entries.clear()}},_="http://www.w3.org/2000/svg",Rt="http://www.w3.org/1999/xlink",wn=new Set(["path","rect","circle","ellipse","line","polyline","polygon","text","tspan","textPath","image"]),kt="defs,clipPath,mask,pattern,marker,symbol,linearGradient,radialGradient,filter,foreignObject,style,title,desc,metadata,script";function En(t){return t.replace(/<svg\b[^>]*>/i,(e)=>{let r=e;if(!/\sxmlns\s*=/.test(r))r=r.replace(/<svg/i,`<svg xmlns="${_}"`);if(/xlink:/.test(t)&&!/xmlns:xlink\s*=/.test(r))r=r.replace(/<svg/i,`<svg xmlns:xlink="${Rt}"`);return r})}function Ft(t){let e=new DOMParser().parseFromString(En(t),"image/svg+xml"),r=e.documentElement;if(!r||r.localName!=="svg"||r.namespaceURI!==_||e.getElementsByTagName("parsererror").length>0)throw Error("badgecraft: the input is not a valid SVG document");for(let n of[r,...r.querySelectorAll("*")]){if(n.namespaceURI!==_||["script","foreignObject","animate","animateMotion","animateTransform","set","discard"].includes(n.localName)){n.remove();continue}for(let i of[...n.attributes])if(/^on/i.test(i.localName))n.removeAttributeNode(i);else if(i.localName==="href"){let o=i.value.trim(),s=n.localName==="image"&&/^data:image\//i.test(o);if(!o.startsWith("#")&&!s)n.removeAttributeNode(i)}}return r}function Tn(t){let e=t.getAttribute("viewBox");if(e){let i=e.trim().split(/[\s,]+/).map(Number);if(i.length===4&&i.every(Number.isFinite)&&i[2]>0&&i[3]>0)return i}let r=t.getAttribute("width"),n=t.getAttribute("height");if(r&&n&&!r.includes("%")&&!n.includes("%")){let i=parseFloat(r),o=parseFloat(n);if(i>0&&o>0)return[0,0,i,o]}return null}function Sn(t){return t.getAttribute("href")??t.getAttributeNS(Rt,"href")}function Rn(t){for(let e=0;e<4;e++){let r=[...t.getElementsByTagNameNS(_,"use")].filter((n)=>!n.closest(kt));if(r.length===0)return;for(let n of r){let i=Sn(n),o=i?.startsWith("#")?[...t.querySelectorAll("[id]")].find((c)=>c.id===i.slice(1)):null;if(!o||o.contains(n)){n.remove();continue}let s=n.ownerDocument,l=n.getAttribute("x")??"0",a=n.getAttribute("y")??"0",h=s.createElementNS(_,"g");for(let c of[...n.attributes]){if(["href","xlink:href","x","y","width","height","transform"].includes(c.name))continue;h.setAttribute(c.name,c.value)}let f=`${n.getAttribute("transform")??""} translate(${l} ${a})`.trim();if(h.setAttribute("transform",f),o.localName==="symbol"){let c=s.createElementNS(_,"svg");c.setAttribute("width",n.getAttribute("width")??o.getAttribute("width")??"100%"),c.setAttribute("height",n.getAttribute("height")??o.getAttribute("height")??"100%");for(let u of["viewBox","preserveAspectRatio"]){let m=o.getAttribute(u);if(m)c.setAttribute(u,m)}c.setAttribute("overflow","visible");for(let u of[...o.childNodes])c.appendChild(u.cloneNode(!0));h.appendChild(c)}else{let c=o.cloneNode(!0);c.removeAttribute("id"),h.appendChild(c)}n.replaceWith(h)}}}function kn(t,e,r){let n=t.ownerDocument,i=n.createElementNS(_,"svg");i.setAttribute("viewBox","0 0 100 100");let o=r.path,s=n.createElementNS(_,"path");if(s.setAttribute("d",o),s.setAttribute("fill","#000"),s.setAttribute("data-relief","flat"),s.setAttribute("data-material",r.material),s.setAttribute("data-mb-frame",""),i.appendChild(s),r.innerRing>0){let h=r.innerRing*100,f=0.84,c=n.createElementNS(_,"path");c.setAttribute("d",o),c.setAttribute("fill","none"),c.setAttribute("stroke","#fff"),c.setAttribute("stroke-width",String(h/0.84)),c.setAttribute("stroke-linejoin","round"),c.setAttribute("transform","translate(50 50) scale(0.84) translate(-50 -50)"),c.setAttribute("data-material","metal"),c.setAttribute("data-mb-frame",""),i.appendChild(c)}let l=r.padding*100,a=n.createElementNS(_,"svg");for(let h of[...t.attributes]){if(/^(xmlns(:.*)?|width|height|x|y|viewBox|preserveAspectRatio|version|baseProfile)$/.test(h.name))continue;a.setAttribute(h.name,h.value)}a.setAttribute("x",String(l)),a.setAttribute("y",String(l)),a.setAttribute("width",String(100-2*l)),a.setAttribute("height",String(100-2*l)),a.setAttribute("viewBox",e.join(" ")),a.setAttribute("preserveAspectRatio","xMidYMid meet"),a.setAttribute("overflow","visible");while(t.firstChild)a.appendChild(t.firstChild);return i.appendChild(a),i}function ge(t,e){return t.closest(`[${e}]`)?.getAttribute(e)??null}var Fn={wire:"metal",raised:"metal",inset:"enamel",flat:"base"},Cn=new Set(["metal","enamel","base","accent"]);function Ge(t,e,r){let n=t.getAttribute(e)??ge(t,e)??ge(t,"data-material");return n&&Cn.has(n)?n:Fn[r]}function vt(t,e){if(!t||t==="none")return!1;if(/^rgba\(.*,\s*0\)$/.test(t)||t==="transparent")return!1;return parseFloat(e||"1")>0.004}function we(t,e){let r=At[t],n=(i)=>r[i]===e.role||r[i]===e.slot?"ff":"00";return`#${n(0)}${n(1)}${n(2)}`}function Ee(t,e,r,n){let i=t.cloneNode(!0),o=i.ownerDocument,s=i.querySelectorAll("[data-mb-i]"),l=new Map,a=(f)=>{let c=l.get(f);if(!c)c=`mb-solid-${f.slice(1)}`,l.set(f,c);return`url(#${c})`};for(let f of s){let c=e[Number(f.getAttribute("data-mb-i"))];f.removeAttribute("data-mb-i");let u=f.getAttribute("style")??"";if(u&&!u.trim().endsWith(";"))u+=";";if(c.hidden){f.setAttribute("style",`${u}display:none !important;`);continue}if(r==="albedo"){if(u+="filter:none !important;mix-blend-mode:normal !important;",c.shape){if(!c.fill&&!c.image)u+="fill:none !important;";if(!c.stroke||c.stroke.slot==="metal")u+="stroke:none !important;";if(c.image&&!c.fill)u+="display:none !important;"}f.setAttribute("style",u);continue}if(u+="opacity:1 !important;filter:none !important;mix-blend-mode:normal !important;",c.shape)if(u+="fill-opacity:1 !important;stroke-opacity:1 !important;marker:none !important;",c.image)u+=c.fill?`filter:${a(we(r,c.fill))} !important;`:"display:none !important;";else if(u+=c.fill?`fill:${we(r,c.fill)} !important;`:"fill:none !important;",c.stroke)u+=`stroke:${we(r,c.stroke)} !important;`;else if(c.outline)u+=`stroke:${we(r,c.outline)} !important;stroke-width:${n}px !important;vector-effect:non-scaling-stroke !important;stroke-linejoin:round !important;stroke-linecap:round !important;stroke-dasharray:none !important;`;else u+="stroke:none !important;";f.setAttribute("style",u)}let h=i.getAttribute("style")??"";if(i.setAttribute("style",`${h}${h&&!h.trim().endsWith(";")?";":""}background:none !important;`),l.size>0){let f=o.createElementNS(_,"defs");for(let[c,u]of l){let m=o.createElementNS(_,"filter");m.setAttribute("id",u),m.setAttribute("color-interpolation-filters","sRGB");let x=o.createElementNS(_,"feFlood");x.setAttribute("flood-color",c);let v=o.createElementNS(_,"feComposite");v.setAttribute("in2","SourceAlpha"),v.setAttribute("operator","in"),m.append(x,v),f.appendChild(m)}i.insertBefore(f,i.firstChild)}return new XMLSerializer().serializeToString(i)}function Ln(t,e,r){if(typeof document>"u")throw Error("badgecraft: SVG preparation needs a browser DOM");let n=document.importNode(Ft(t),!0),i=document.createElement("div");i.setAttribute("aria-hidden","true"),i.style.cssText="position:fixed;left:-10000px;top:-10000px;width:64px;height:64px;overflow:hidden;opacity:0;pointer-events:none;contain:strict;",i.style.color=e.color;let o=i.attachShadow({mode:"open"});(document.body??document.documentElement).appendChild(i);try{Rn(n),o.appendChild(n);let s=Tn(n);if(!s){let b=n.getBBox?.();s=b&&b.width>0&&b.height>0?[b.x,b.y,b.width,b.height]:[0,0,100,100]}if(e.frame){let b=kn(n,s,e.frame);n.replaceWith(b),n=b,s=[0,0,100,100]}let l=[...n.querySelectorAll("*")].filter((b)=>!b.closest(kt)),a=new Map,h=(b)=>{if(!b||b===n.parentNode)return!1;let R=a.get(b);if(R!==void 0)return R;let T=getComputedStyle(b),P=T.display==="none"||parseFloat(T.opacity||"1")<=0.004||b!==n&&h(b.parentElement);return a.set(b,P),P},f=l.map((b)=>{let R=wn.has(b.localName),T=b.localName==="image",P=h(b)||R&&getComputedStyle(b).visibility==="hidden",B=!1,q=!1,te="";if(R&&!P){let C=getComputedStyle(b);B=T||b.localName!=="line"&&vt(C.fill,C.fillOpacity),q=!T&&vt(C.stroke,C.strokeOpacity)&&parseFloat(C.strokeWidth)>0,te=C.fill}return{el:b,hidden:P,shape:R,image:T,hasFill:B,hasStroke:q,fillPaint:te,frame:!!b.closest("[data-mb-frame]")}}),c=f.filter((b)=>b.shape&&!b.hidden&&!b.frame),u=c.some((b)=>b.hasStroke&&ge(b.el,"data-stroke-relief")!=="none"),m=new Set(c.filter((b)=>b.hasFill&&!b.image).map((b)=>b.fillPaint)),x=c.some((b)=>b.image),v=e.mode!=="auto"?e.mode:u||x||m.size>1||[...m].some((b)=>b.startsWith("url("))?"cloisonne":"embossed",p=e.outline==="auto"?v==="cloisonne"&&!u&&m.size>1?F.autoOutline:0:Math.max(0,e.outline),A=f.map((b)=>{let R={hidden:b.hidden,shape:b.shape,image:b.image,fill:null,stroke:null,outline:null};if(b.hidden||!b.shape)return R;if(b.hasFill){let T=ge(b.el,"data-relief")??(v==="embossed"?"raised":"inset");if(T==="raised"||T==="inset"||T==="flat")R.fill={role:T,slot:Ge(b.el,"data-fill-material",T)}}if(b.hasStroke){let T=ge(b.el,"data-stroke-relief")??"raised",P=T==="raised"?"wire":T==="inset"||T==="flat"?T:null;if(P)R.stroke={role:P,slot:Ge(b.el,"data-stroke-material",P)}}else if(p>0&&R.fill&&R.fill.role==="inset"&&!b.image&&!b.frame)R.outline={role:"wire",slot:Ge(b.el,"data-stroke-material","wire")};return R});l.forEach((b,R)=>b.setAttribute("data-mb-i",String(R)));let g=0.03+p*0.6,[y,M,w,k]=s,N=Math.max(w,k)*(1+2*g);if(n.setAttribute("viewBox",`${y+w/2-N/2} ${M+k/2-N/2} ${N} ${N}`),n.setAttribute("width",String(r)),n.setAttribute("height",String(r)),n.setAttribute("preserveAspectRatio","xMidYMid meet"),n.removeAttribute("x"),n.removeAttribute("y"),!n.getAttribute("color"))n.setAttribute("color",e.color);let I=p*r;return{roles:Ee(n,A,"roles",I),slotsA:Ee(n,A,"slotsA",I),slotsB:Ee(n,A,"slotsB",I),albedo:Ee(n,A,"albedo",I),mode:v,outline:p}}finally{i.remove()}}function Pn(t){return new Promise((e,r)=>{let n=new Image;n.decoding="async",n.onload=()=>e(n),n.onerror=()=>r(Error("badgecraft: the browser could not render the SVG")),n.src=t})}async function Te(t,e,r){let n=URL.createObjectURL(new Blob([t],{type:"image/svg+xml;charset=utf-8"}));try{let i=await Pn(n),o=document.createElement("canvas");o.width=e,o.height=e;let s=o.getContext("2d",{willReadFrequently:!0});if(!s)throw Error("badgecraft: 2D canvas unavailable");if(r)s.fillStyle=r,s.fillRect(0,0,e,e);return s.drawImage(i,0,0,e,e),s.getImageData(0,0,e,e).data}finally{URL.revokeObjectURL(n)}}async function Nn(t,e,r){let n=Ln(t,e.prepare,r),[i,o,s,l]=await Promise.all([Te(n.roles,r,"#000"),Te(n.slotsA,r,"#000"),Te(n.slotsB,r,"#000"),Te(n.albedo,r)]);return An({size:r,roles:i,slotsA:o,slotsB:s,albedo:l,params:e.params})}var In=new St({entries:8,bytes:50331648,sizeOf:(t)=>t.surface.byteLength+t.albedo.byteLength+t.weights.byteLength});function Un(t,e,r){let n=`${rt(t)}:${rt(ce(e))}:${r}`;return{key:n,bake:()=>In.get(n,()=>Nn(t,e,r))}}function _n(t){let e=new Uint8Array(t),r=0,n=()=>{let m="";while(r<e.length&&e[r]!==10)m+=String.fromCharCode(e[r++]);if(r>=e.length)throw Error("badgecraft: truncated HDR header");return r++,m.replace(/\r$/,"")};if(!n().startsWith("#?"))throw Error("badgecraft: not a Radiance HDR file");let o=n();while(o.length>0)o=n();let s=n().match(/-Y\s+(\d+)\s+\+X\s+(\d+)/);if(!s)throw Error("badgecraft: unsupported HDR orientation");let l=Number(s[1]),a=Number(s[2]);if(a<1||l<1||a*l>16777216)throw Error("badgecraft: invalid or oversized HDR dimensions");let h=(m)=>{if(r+m>e.length)throw Error("badgecraft: truncated HDR pixels")},f=new Uint8Array(a*l*4),c=new Uint8Array(a*4);for(let m=0;m<l;m++){if(h(4),!(a>=8&&a<32768&&e[r]===2&&e[r+1]===2&&!(e[r+2]&128))){h(a*4),f.set(e.subarray(r,r+a*4),m*a*4),r+=a*4;continue}if((e[r+2]<<8|e[r+3])!==a)throw Error("badgecraft: HDR scanline width mismatch");r+=4;for(let v=0;v<4;v++){let p=0;while(p<a){h(1);let A=e[r++],g=A>128?A-128:A;if(g===0||p+g>a)throw Error("badgecraft: invalid HDR run length");if(h(A>128?1:g),A>128){A-=128;let y=e[r++];for(let M=0;M<A;M++)c[p++*4+v]=y}else for(let y=0;y<A;y++)c[p++*4+v]=e[r++]}}f.set(c,m*a*4)}let u=new Float32Array(a*l*4);for(let m=0;m<a*l;m++){let x=f[m*4+3],v=x?Math.pow(2,x-136):0;u[m*4]=f[m*4]*v,u[m*4+1]=f[m*4+1]*v,u[m*4+2]=f[m*4+2]*v,u[m*4+3]=1}return{width:a,height:l,data:u}}function Bn(t,e){let r=Math.min(e,384),n=[],i=[],o=[],s=new Map,l=[],a=(u,m)=>{let x=Math.max(0,Math.min(e-1,u*e-0.5)),v=Math.max(0,Math.min(e-1,m*e-0.5)),p=Math.floor(x),A=Math.floor(v),g=Math.min(p+1,e-1),y=Math.min(A+1,e-1),M=t[(A*e+p)*4+3]*(1-x+p)+t[(A*e+g)*4+3]*(x-p),w=t[(y*e+p)*4+3]*(1-x+p)+t[(y*e+g)*4+3]*(x-p);return M*(1-v+A)+w*(v-A)};for(let u=0;u<=r;u++)for(let m=0;m<=r;m++)n.push(m/r,u/r,0),o.push(a(m/r,u/r));let h=(u,m)=>{if(o[u]===0)return u;if(o[m]===0)return m;let x=u<m?`${u}:${m}`:`${m}:${u}`,v=s.get(x);if(v!==void 0)return v;let p=0,A=1;for(let M=0;M<12;M++){let w=(p+A)/2;if(a(n[u*3]*(1-w)+n[m*3]*w,n[u*3+1]*(1-w)+n[m*3+1]*w)>=0===o[u]>=0)p=w;else A=w}let g=(p+A)/2,y=n.length/3;return n.push(n[u*3]*(1-g)+n[m*3]*g,n[u*3+1]*(1-g)+n[m*3+1]*g,0),o.push(0),s.set(x,y),y},f=(u,m,x)=>{let v=[u,m,x],p=[];for(let A=0;A<3;A++){let g=v[A],y=v[(A+1)%3];if(o[g]>=0)p.push(g);if(o[g]>=0!==o[y]>=0)p.push(h(g,y))}for(let A=p.length-1;A>=0;A--)if(p[A]===p[(A+1)%p.length])p.splice(A,1);if(p.length<3)return;for(let A=1;A+1<p.length;A++)i.push(p[0],p[A],p[A+1]);for(let A=0;A<p.length;A++){let g=p[A],y=p[(A+1)%p.length],M=[0,1].some((w)=>n[g*3+w]===n[y*3+w]&&(n[g*3+w]===0||n[g*3+w]===1));if(o[g]===0&&o[y]===0||M)l.push([g,y])}};for(let u=0;u<r;u++)for(let m=0;m<r;m++){let x=u*(r+1)+m,v=x+1,p=x+r+1,A=p+1,g=o[x],y=o[v],M=o[p],w=o[A];if(g<0&&y<0&&M<0&&w<0)continue;if(g>0&&y>0&&M>0&&w>0&&m>0&&u>0&&m<r-1&&u<r-1){i.push(x,p,v,v,p,A);continue}f(x,p,v),f(v,p,A)}let c=i.length;for(let[u,m]of l){let x=n.length/3;for(let[v,p]of[[u,1],[u,-1],[m,1],[m,-1]])n.push(n[v*3],n[v*3+1],p);i.push(x,x+1,x+2,x+2,x+1,x+3)}return{vertices:new Float32Array(n),indices:new Uint32Array(i),faceCount:c}}function Dn(t,e,r,n){let i=1/Math.tan(t/2),o=1/(r-n),s=new Float32Array(16);return s[0]=i/e,s[5]=i,s[10]=(n+r)*o,s[11]=-1,s[14]=2*n*r*o,s}function Ze(t,e){let r=new Float32Array(16);for(let n=0;n<4;n++)for(let i=0;i<4;i++)r[n*4+i]=t[i]*e[n*4]+t[4+i]*e[n*4+1]+t[8+i]*e[n*4+2]+t[12+i]*e[n*4+3];return r}function zn(t,e,r){let n=Ne();return n[12]=t,n[13]=e,n[14]=r,n}function Ne(){let t=new Float32Array(16);return t[0]=t[5]=t[10]=t[15]=1,t}function On(t,e,r=0){let n=Math.cos(t),i=Math.sin(t),o=Math.cos(e),s=Math.sin(e),l=Ne();l[5]=n,l[6]=i,l[9]=-i,l[10]=n;let a=Ne();a[0]=o,a[2]=-s,a[8]=s,a[10]=o;let h=Ze(a,l);if(r){let f=Math.cos(r),c=Math.sin(r),u=Ne();u[0]=f,u[1]=c,u[4]=-c,u[5]=f,h=Ze(h,u)}return h}function qn(t){return new Float32Array([t[0],t[1],t[2],t[4],t[5],t[6],t[8],t[9],t[10]])}var oe=512,Se=6,ie=64;function pt(t,e,r){let n=t.createShader(e);if(t.shaderSource(n,r),t.compileShader(n),!t.getShaderParameter(n,t.COMPILE_STATUS)&&!t.isContextLost()){let i=t.getShaderInfoLog(n);throw t.deleteShader(n),Error(`badgecraft: shader compile failed
${i}`)}return n}function ve(t,e,r){let n=t.createProgram(),i=pt(t,t.VERTEX_SHADER,e),o=pt(t,t.FRAGMENT_SHADER,r);if(t.attachShader(n,i),t.attachShader(n,o),t.linkProgram(n),t.deleteShader(i),t.deleteShader(o),!t.getProgramParameter(n,t.LINK_STATUS)&&!t.isContextLost())throw Error(`badgecraft: program link failed
${t.getProgramInfoLog(n)}`);let s={},l=t.getProgramParameter(n,t.ACTIVE_UNIFORMS);for(let a=0;a<l;a++){let h=t.getActiveUniform(n,a);if(!h)continue;let f=h.name.replace(/\[0\]$/,"");s[f]=t.getUniformLocation(n,h.name)}return{program:n,u:s}}var Re,Xn=class t{constructor(){this.generation=0,this.floatTargets=!1,this.floatLinear=!1,this.anisotropy=null,this.maxAnisotropy=1,this.renderLimit=2048,this.badgeCache=new mt(4000,(r)=>this.isLive(r)&&this.deleteBadgeTextures(r)),this.envCache=new mt(5000,(r)=>{if(!this.isLive(r))return;this.gl.deleteTexture(r.spec),this.gl.deleteTexture(r.irr)}),this.listeners=new Set,this.materialColor=new Float32Array(16),this.materialA=new Float32Array(16),this.materialB=new Float32Array(16),this.materialC=new Float32Array(16),this.canvas=document.createElement("canvas"),this.canvas.width=256,this.canvas.height=256;let e=this.canvas.getContext("webgl2",{alpha:!0,premultipliedAlpha:!0,antialias:!0,depth:!0,stencil:!1,preserveDrawingBuffer:!1});if(!e)throw Error("badgecraft: WebGL2 is not available");this.gl=e,this.canvas.addEventListener("webglcontextlost",(r)=>r.preventDefault()),this.canvas.addEventListener("webglcontextrestored",()=>{this.badgeCache.clear(),this.envCache.clear(),this.init(),this.generation++,this.listeners.forEach((r)=>r())}),this.init()}static shared(){if(Re===void 0)try{Re=new t}catch(e){console.warn(e),Re=null}return Re}onRestore(e){return this.listeners.add(e),()=>this.listeners.delete(e)}init(){let e=this.gl;this.renderLimit=Math.min(2048,e.getParameter(e.MAX_RENDERBUFFER_SIZE)),this.floatTargets=!!e.getExtension("EXT_color_buffer_float"),this.anisotropy=e.getExtension("EXT_texture_filter_anisotropic"),this.maxAnisotropy=this.anisotropy?Math.min(2,e.getParameter(this.anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT)):1,this.floatLinear=!!e.getExtension("OES_texture_float_linear"),this.badgeProgram=ve(e,cn,fn),this.shadowProgram=ve(e,un,hn),this.envProgram=ve(e,Ve,sn),this.prefilterProgram=ve(e,Ve,an),this.irrProgram=ve(e,Ve,ln),this.fbo=e.createFramebuffer(),this.emptyVao=e.createVertexArray();let r=new Float32Array([0,0,1,0,0,1,1,1]),n=new Uint16Array([0,2,1,1,2,3]);this.shadowQuad=e.createVertexArray(),e.bindVertexArray(this.shadowQuad);let i=e.createBuffer();e.bindBuffer(e.ARRAY_BUFFER,i),e.bufferData(e.ARRAY_BUFFER,r,e.STATIC_DRAW),e.enableVertexAttribArray(0),e.vertexAttribPointer(0,2,e.FLOAT,!1,0,0);let o=e.createBuffer();e.bindBuffer(e.ELEMENT_ARRAY_BUFFER,o),e.bufferData(e.ELEMENT_ARRAY_BUFFER,n,e.STATIC_DRAW),e.bindVertexArray(null)}get contextLost(){return this.gl.isContextLost()}isLive(e){return e.generation===this.generation&&!this.gl.isContextLost()}texture(e,r,n,i,o,s){let l=this.gl,a=l.createTexture();if(l.bindTexture(l.TEXTURE_2D,a),l.pixelStorei(l.UNPACK_ALIGNMENT,1),l.texImage2D(l.TEXTURE_2D,0,e,i,i,0,r,n,o),l.texParameteri(l.TEXTURE_2D,l.TEXTURE_WRAP_S,l.CLAMP_TO_EDGE),l.texParameteri(l.TEXTURE_2D,l.TEXTURE_WRAP_T,l.CLAMP_TO_EDGE),l.texParameteri(l.TEXTURE_2D,l.TEXTURE_MAG_FILTER,l.LINEAR),s){if(l.generateMipmap(l.TEXTURE_2D),l.texParameteri(l.TEXTURE_2D,l.TEXTURE_MIN_FILTER,l.LINEAR_MIPMAP_LINEAR),this.anisotropy)l.texParameterf(l.TEXTURE_2D,this.anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,this.maxAnisotropy)}else l.texParameteri(l.TEXTURE_2D,l.TEXTURE_MIN_FILTER,l.LINEAR);return a}acquireBadgeTextures(e,r){return this.badgeCache.acquire(e,async()=>this.createBadgeTextures(await r()))}releaseBadgeTextures(e){this.badgeCache.release(e)}createBadgeTextures(e){let r=this.gl,n=Bn(e.surface,e.size),i=r.createVertexArray(),o=r.createBuffer(),s=r.createBuffer();return r.bindVertexArray(i),r.bindBuffer(r.ARRAY_BUFFER,o),r.bufferData(r.ARRAY_BUFFER,n.vertices,r.STATIC_DRAW),r.enableVertexAttribArray(0),r.vertexAttribPointer(0,2,r.FLOAT,!1,12,0),r.enableVertexAttribArray(1),r.vertexAttribPointer(1,1,r.FLOAT,!1,12,8),r.bindBuffer(r.ELEMENT_ARRAY_BUFFER,s),r.bufferData(r.ELEMENT_ARRAY_BUFFER,n.indices,r.STATIC_DRAW),r.bindVertexArray(null),{mesh:i,vertexBuffer:o,indexBuffer:s,faceCount:n.faceCount,sideCount:n.indices.length-n.faceCount,surface:this.texture(r.RGBA16F,r.RGBA,r.FLOAT,e.size,e.surface,this.floatTargets),albedo:this.texture(r.SRGB8_ALPHA8,r.RGBA,r.UNSIGNED_BYTE,e.size,e.albedo,!0),weights:this.texture(r.RGBA8,r.RGBA,r.UNSIGNED_BYTE,e.size,e.weights,!0),size:e.size,heightScale:e.heightScale,generation:this.generation}}deleteBadgeTextures(e){let r=this.gl;r.deleteVertexArray(e.mesh),r.deleteBuffer(e.vertexBuffer),r.deleteBuffer(e.indexBuffer),r.deleteTexture(e.surface),r.deleteTexture(e.albedo),r.deleteTexture(e.weights)}acquireEnvironment(e){return this.envCache.acquire(e.key,()=>this.buildEnvironment(e))}releaseEnvironment(e){this.envCache.release(e)}envFormat(){let e=this.gl;return this.floatTargets?{internal:e.RGBA16F,type:e.HALF_FLOAT,scale:1}:{internal:e.RGBA8,type:e.UNSIGNED_BYTE,scale:8}}allocEnvTexture(e,r,n){let i=this.gl,{internal:o}=this.envFormat(),s=i.createTexture();return i.bindTexture(i.TEXTURE_2D,s),i.texStorage2D(i.TEXTURE_2D,n,o,e,r),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_WRAP_S,i.REPEAT),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_WRAP_T,i.CLAMP_TO_EDGE),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_MAG_FILTER,i.LINEAR),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_MIN_FILTER,n>1?i.LINEAR_MIPMAP_LINEAR:i.LINEAR),s}async buildEnvironment(e){let r=this.gl,{scale:n}=this.envFormat(),i=this.generation,o=e.kind==="image"?await this.loadImageEnvironment(e.spec.url,e.spec.intensity/n):null;if(r.isContextLost()||i!==this.generation)throw Error("badgecraft: environment invalidated by context loss");let s=oe*2,l=oe,a=Math.floor(Math.log2(s))+1,h=this.allocEnvTexture(s,l,a);try{if(e.kind==="procedural")this.renderProcedural(h,s,l,e.spec,n);else if(o)this.uploadImageEnvironment(h,s,l,o)}catch(v){throw r.deleteTexture(h),v}r.bindTexture(r.TEXTURE_2D,h),r.generateMipmap(r.TEXTURE_2D);let f=this.allocEnvTexture(oe,oe/2,Se),c=4*Math.PI/(s*l),u=this.prefilterProgram;r.useProgram(u.program),r.activeTexture(r.TEXTURE0),r.bindTexture(r.TEXTURE_2D,h),r.uniform1i(u.u.uSrc,0),r.uniform1f(u.u.uTexelSolidAngle,c);for(let v=0;v<Se;v++){let p=oe>>v,A=Math.max(1,oe/2>>v);this.bindTarget(f,v,p,A),r.uniform2f(u.u.uSize,p,A),r.uniform1f(u.u.uRoughness,v/(Se-1)),this.fullscreen()}let m=this.allocEnvTexture(ie,ie/2,1),x=this.irrProgram;return r.useProgram(x.program),r.bindTexture(r.TEXTURE_2D,h),r.uniform1i(x.u.uSrc,0),r.uniform1f(x.u.uTexelSolidAngle,c),this.bindTarget(m,0,ie,ie/2),r.uniform2f(x.u.uSize,ie,ie/2),this.fullscreen(),r.bindFramebuffer(r.FRAMEBUFFER,null),r.deleteTexture(h),{spec:f,irr:m,maxLod:Se-1,scale:n,generation:i}}bindTarget(e,r,n,i){let o=this.gl;o.bindFramebuffer(o.FRAMEBUFFER,this.fbo),o.framebufferTexture2D(o.FRAMEBUFFER,o.COLOR_ATTACHMENT0,o.TEXTURE_2D,e,r),o.viewport(0,0,n,i),o.disable(o.BLEND),o.disable(o.DEPTH_TEST),o.disable(o.CULL_FACE),o.disable(o.SCISSOR_TEST)}fullscreen(){let e=this.gl;e.bindVertexArray(this.emptyVao),e.drawArrays(e.TRIANGLES,0,3),e.bindVertexArray(null)}renderProcedural(e,r,n,i,o){let s=this.gl,l=this.envProgram,{intensity:a}=i,h=i.lights.slice(0,j),f=new Float32Array(j*3),c=new Float32Array(j*3),u=new Float32Array(j*4);h.forEach((p,A)=>{let g=p.azimuth*Math.PI/180,y=p.elevation*Math.PI/180;f.set([Math.sin(g)*Math.cos(y),Math.sin(y),Math.cos(g)*Math.cos(y)],A*3);let M=se(p.color),w=p.intensity*a;c.set([M[0]*w,M[1]*w,M[2]*w],A*3);let k=(N)=>Math.tan(N*Math.PI/360);u.set([k(p.size[0]),k(p.size[1]),p.softness,p.shape==="circle"?1:0],A*4)});let m=se(i.top).map((p)=>p*a),x=se(i.horizon).map((p)=>p*a),v=se(i.bottom).map((p)=>p*a);s.useProgram(l.program),this.bindTarget(e,0,r,n),s.uniform2f(l.u.uSize,r,n),s.uniform3fv(l.u.uTop,m),s.uniform3fv(l.u.uHorizon,x),s.uniform3fv(l.u.uBottom,v),s.uniform1i(l.u.uLightCount,h.length),s.uniform3fv(l.u.uLightDir,f),s.uniform3fv(l.u.uLightColor,c),s.uniform4fv(l.u.uLightShape,u),s.uniform1f(l.u.uScale,1/o),this.fullscreen()}async loadImageEnvironment(e,r){let n,i,o;if(/\.hdr(\?|#|$)/i.test(e)){let s=await fetch(e);if(!s.ok)throw Error(`badgecraft: failed to load environment ${e}`);({width:n,height:i,data:o}=_n(await s.arrayBuffer()))}else{let s=new Image;s.crossOrigin="anonymous",s.src=e,await s.decode();let l=Math.min(1,2048/Math.max(s.naturalWidth,s.naturalHeight));n=Math.max(1,Math.round(s.naturalWidth*l)),i=Math.max(1,Math.round(s.naturalHeight*l));let a=document.createElement("canvas");a.width=n,a.height=i;let h=a.getContext("2d");h.drawImage(s,0,0,n,i);let f=h.getImageData(0,0,n,i).data;o=new Float32Array(n*i*4);let c=new Float32Array(256);for(let u=0;u<256;u++)c[u]=Pe(u/255);for(let u=0;u<n*i;u++)o[u*4]=c[f[u*4]],o[u*4+1]=c[f[u*4+1]],o[u*4+2]=c[f[u*4+2]],o[u*4+3]=1}for(let s=0;s<o.length;s++)if((s&3)!==3)o[s]*=r;return{width:n,height:i,data:o}}uploadImageEnvironment(e,r,n,i){let o=this.gl,{width:s,height:l,data:a}=i,h=o.getParameter(o.MAX_TEXTURE_SIZE);if(s>h||l>h)throw Error(`badgecraft: environment dimensions exceed the GPU texture limit (${h}px)`);let f=o.createTexture();o.bindTexture(o.TEXTURE_2D,f),o.pixelStorei(o.UNPACK_ALIGNMENT,1),o.texImage2D(o.TEXTURE_2D,0,this.floatLinear?o.RGBA32F:o.RGBA16F,s,l,0,o.RGBA,o.FLOAT,a),o.texParameteri(o.TEXTURE_2D,o.TEXTURE_MIN_FILTER,o.LINEAR),o.texParameteri(o.TEXTURE_2D,o.TEXTURE_MAG_FILTER,o.LINEAR),o.texParameteri(o.TEXTURE_2D,o.TEXTURE_WRAP_S,o.REPEAT),o.texParameteri(o.TEXTURE_2D,o.TEXTURE_WRAP_T,o.CLAMP_TO_EDGE);let c=this.prefilterProgram;o.useProgram(c.program),o.activeTexture(o.TEXTURE0),o.uniform1i(c.u.uSrc,0),o.uniform1f(c.u.uRoughness,0),o.uniform1f(c.u.uTexelSolidAngle,4*Math.PI/(s*l)),this.bindTarget(e,0,r,n),o.bindTexture(o.TEXTURE_2D,f),o.uniform2f(c.u.uSize,r,n),this.fullscreen(),o.deleteTexture(f)}ensureSize(e,r){let n=this.canvas;if(n.width>=e&&n.height>=r)return;n.width=Math.max(n.width,Math.ceil(e/128)*128),n.height=Math.max(n.height,Math.ceil(r/128)*128)}draw(e,r){let n=this.gl;if(n.isContextLost())return;let i=Math.max(1,Math.min(2,this.renderLimit/Math.max(e.width,e.height))),o=Math.round(e.width*i),s=Math.round(e.height*i);this.ensureSize(o,s),n.bindFramebuffer(n.FRAMEBUFFER,null),n.viewport(0,0,o,s),n.enable(n.SCISSOR_TEST),n.scissor(0,0,o,s),n.clearColor(0,0,0,0),n.clearDepth(1),n.depthMask(!0),n.clear(n.COLOR_BUFFER_BIT|n.DEPTH_BUFFER_BIT),n.enable(n.BLEND),n.blendFunc(n.ONE,n.ONE_MINUS_SRC_ALPHA),n.enable(n.DEPTH_TEST),n.depthFunc(n.LEQUAL);let l=22*Math.PI/180,a=o/s,h=0.5/(1-2*e.padding),c=(a>=1?h:h/a)/Math.tan(l/2),u=Dn(l,a,Math.max(0.05,c-2),c+2),m=Ze(u,zn(0,0,-c)),x=On(e.pitch,e.yaw,e.roll),v=qn(x),p=e.locked?0:e.maps.heightScale,A=e.locked?0:e.thickness,g=Math.max(1,e.edge*e.maps.size);if(n.activeTexture(n.TEXTURE0),n.bindTexture(n.TEXTURE_2D,e.maps.surface),e.shadow>0&&!e.locked){let M=this.shadowProgram;n.useProgram(M.program),n.depthMask(!1),n.disable(n.CULL_FACE),n.uniformMatrix4fv(M.u.uModel,!1,x),n.uniformMatrix4fv(M.u.uViewProj,!1,m),n.uniform1i(M.u.uSurface,0),n.uniform1f(M.u.uZ,-A-0.01),n.uniform1f(M.u.uOffset,0.018),n.uniform1f(M.u.uOpacity,e.shadow),n.uniform1f(M.u.uBlur,0.022*e.maps.size),n.bindVertexArray(this.shadowQuad),n.drawElements(n.TRIANGLES,6,n.UNSIGNED_SHORT,0),n.depthMask(!0)}let y=this.badgeProgram;if(n.useProgram(y.program),n.activeTexture(n.TEXTURE1),n.bindTexture(n.TEXTURE_2D,e.maps.albedo),n.activeTexture(n.TEXTURE2),n.bindTexture(n.TEXTURE_2D,e.maps.weights),n.activeTexture(n.TEXTURE3),n.bindTexture(n.TEXTURE_2D,e.env.spec),n.activeTexture(n.TEXTURE4),n.bindTexture(n.TEXTURE_2D,e.env.irr),n.uniform1i(y.u.uSurface,0),n.uniform1i(y.u.uAlbedo,1),n.uniform1i(y.u.uWeights,2),n.uniform1i(y.u.uEnvSpec,3),n.uniform1i(y.u.uEnvIrr,4),n.uniform1f(y.u.uEnvMaxLod,e.env.maxLod),n.uniform1f(y.u.uEnvScale,e.env.scale),n.uniform1f(y.u.uEnvRotation,e.envRotation/(2*Math.PI)),n.uniformMatrix4fv(y.u.uModel,!1,x),n.uniformMatrix4fv(y.u.uViewProj,!1,m),n.uniformMatrix3fv(y.u.uNormalMatrix,!1,v),n.uniform3f(y.u.uCamPos,0,0,c),n.uniform1f(y.u.uMapSize,e.maps.size),n.uniform1f(y.u.uPixelScale,i),n.uniform1f(y.u.uDepth,p),n.uniform1f(y.u.uThickness,A),n.uniform1f(y.u.uEdgeTexels,g),n.uniform1f(y.u.uAo,e.ao),n.uniform1f(y.u.uExposure,e.exposure),n.uniform1i(y.u.uToneMap,e.toneMapping),n.uniform1f(y.u.uLocked,e.locked?1:0),n.uniform3fv(y.u.uLockedColor,e.lockedColor),n.uniform1f(y.u.uShine,e.shine),this.setMaterials(y.u,e.materials),n.enable(n.CULL_FACE),n.cullFace(n.BACK),n.bindVertexArray(e.maps.mesh),!e.locked)n.frontFace(n.CW),n.uniform1f(y.u.uSide,-1),n.drawElements(n.TRIANGLES,e.maps.faceCount,n.UNSIGNED_INT,0);if(n.frontFace(n.CCW),n.uniform1f(y.u.uSide,1),n.drawElements(n.TRIANGLES,e.maps.faceCount,n.UNSIGNED_INT,0),!e.locked&&e.maps.sideCount>0)n.uniform1f(y.u.uSide,0),n.drawElements(n.TRIANGLES,e.maps.sideCount,n.UNSIGNED_INT,e.maps.faceCount*4);n.bindVertexArray(null),n.disable(n.SCISSOR_TEST),r.clearRect(0,0,r.canvas.width,r.canvas.height),r.imageSmoothingEnabled=!0,r.imageSmoothingQuality="high",r.drawImage(this.canvas,0,this.canvas.height-s,o,s,0,0,r.canvas.width,r.canvas.height)}setMaterials(e,r){let n=this.gl,i=this.materialColor,o=this.materialA,s=this.materialB,l=this.materialC;r.forEach((a,h)=>{let f=se(a.color),c=h*4;i[c]=f[0],i[c+1]=f[1],i[c+2]=f[2],i[c+3]=a.useSvgColor?1:0,o[c]=a.metalness,o[c+1]=a.roughness,o[c+2]=a.clearcoat,o[c+3]=a.clearcoatRoughness;let u=((a.ior-1)/(a.ior+1))**2,m=((a.ior-1.5)/(a.ior+1.5))**2,x=Math.min(1,Math.max(0,a.clearcoat));s[c]=u+(m-u)*x,s[c+1]=a.iridescence,s[c+2]=a.iridescenceThickness,s[c+3]=a.flakes,l[c]=a.brushed,l[c+1]=Le[a.brushDirection]??0,l[c+2]=a.flakeScale,l[c+3]=a.emissive}),n.uniform4fv(e.uMatColor,i),n.uniform4fv(e.uMatA,o),n.uniform4fv(e.uMatB,s),n.uniform4fv(e.uMatC,l)}},ae=new Set,be=new Set,_e=0,ke=0,Qe=!1;function Ct(t){_e=0,Qe=!0;let e=ke?Math.min(0.05,(t-ke)/1000):0.016666666666666666;ke=t,be.clear();for(let r of[...ae]){if(!ae.has(r))continue;let n=!1;try{n=r.frame(e,t)}catch(i){console.error(i)}if(!n&&!be.has(r))ae.delete(r)}if(be.clear(),Qe=!1,ae.size>0)_e=requestAnimationFrame(Ct);else ke=0}function $n(t){if(ae.add(t),Qe){be.add(t);return}if(!_e&&typeof requestAnimationFrame<"u")_e=requestAnimationFrame(Ct)}function Wn(t){ae.delete(t),be.delete(t)}var Hn=new St({entries:32});async function Vn(t){if(typeof t!=="string")return new XMLSerializer().serializeToString(t);let e=t.trim();if(!e)throw Error("badgecraft: SVG source is empty");if(e.startsWith("<"))return e;if(/^data:/i.test(e)){let n=e.indexOf(",");if(n<0)throw Error("badgecraft: invalid SVG data URL");let i=e.slice(0,n),o=decodeURIComponent(e.slice(n+1));if(!/;base64\s*$/i.test(i))return o;let s=Uint8Array.from(atob(o),(l)=>l.charCodeAt(0));return new TextDecoder("utf-8",{fatal:!0}).decode(s)}let r=new URL(e,document.baseURI).href;return Hn.get(r,async()=>{let n=await fetch(r);if(!n.ok)throw Error(`badgecraft: failed to load SVG from ${e} (${n.status})`);return n.text()})}var Gn=2048,gt=120,pe=(t)=>Math.round(t/360)*360,bt=(t,e)=>t>e*1.25;function je(t,e,r,n){let i=Math.ceil(e/0.004166666666666667),o=e/i;for(let s=0;s<i;s++){let l=r*(t.target-t.x)-n*t.v;t.v+=l*o,t.x+=t.v*o}if(Math.abs(t.target-t.x)<0.02&&Math.abs(t.v)<0.2)return t.x=t.target,t.v=0,!1;return!0}var Fe=()=>typeof matchMedia<"u"&&matchMedia("(prefers-reduced-motion: reduce)").matches,Lt=class{constructor(t,e){if(this.maps=null,this.mapSize=0,this.pendingSize=0,this.env=null,this.fallbackImage=null,this.bakeToken=0,this.envToken=0,this.visible=!0,this.destroyed=!1,this.dirty=!0,this.isReady=!1,this.cleanups=[],this.pitch={x:0,v:0,target:0},this.yaw={x:0,v:0,target:0},this.hover=null,this.drag=null,this.coasting=!1,this.spinning=!1,this.time=0,this.shine=0,this.shineStart=-1,this.host=t,this.options={...e},this.resolved=dt(this.options),this.ready=new Promise((n,i)=>{this.resolveReady=n,this.rejectReady=i}),this.ready.catch(()=>{}),this.canvas=document.createElement("canvas"),this.canvas.setAttribute("aria-hidden","true"),this.canvas.style.cssText="display:block;width:100%;height:100%;",this.canvas.width=0,this.canvas.height=0,t.appendChild(this.canvas),!t.hasAttribute("role"))t.setAttribute("role","img");this.ensureHostSize();let r=this.canvas.getContext("2d");if(!r)throw this.canvas.remove(),Error("badgecraft: 2D canvas unavailable");if(this.ctx=r,this.renderer=Xn.shared(),this.renderer)this.cleanups.push(this.renderer.onRestore(()=>this.handleContextRestore()));this.observe(),this.bindPointer(),this.applyInteractionStyle(),this.loadEnvironment()}ensureHostSize(){let t=this.host;if(t.getClientRects().length>0){let e=getComputedStyle(t);if(t.clientHeight===0&&!e.aspectRatio.includes("/"))t.style.aspectRatio="1 / 1";if(t.clientWidth===0&&e.display==="inline")t.style.display="inline-block";if(t.clientWidth===0&&!t.style.width)t.style.width=`${ye}px`}}update(t){this.setOptions({...this.options,...t})}setOptions(t){if(this.destroyed)return;let e=this.resolved,r=this.options.svg;this.options={...t},this.resolved=dt(this.options);let n=this.resolved,i=n.quality==="auto"&&n.render.padding!==e.render.padding&&bt(this.targetMapSize(),this.mapSize);if(n.bakeKey!==e.bakeKey||this.options.svg!==r||n.quality!==e.quality||i)this.rebuild();if(n.render.environment.key!==e.render.environment.key)this.loadEnvironment();if(n.render.interaction!==e.render.interaction||n.render.locked!==e.render.locked)this.stopMotion(),this.applyInteractionStyle();if(n.renderKey!==e.renderKey)this.invalidate()}spin(t=1){if(this.destroyed||this.resolved.render.locked||!Number.isFinite(t*360)||Fe())return;this.spinning=!0,this.coasting=!1,this.yaw.target=pe(this.yaw.x)+360*t,this.pitch.target=0,this.invalidate()}glint(){if(this.destroyed||this.resolved.render.locked||Fe())return;this.shineStart=this.time,this.invalidate()}toDataURL(t="image/png",e){return this.renderNow(),this.canvas.toDataURL(t,e)}async toBlob(t="image/png",e){return this.renderNow(),new Promise((r)=>this.canvas.toBlob(r,t,e))}destroy(){if(this.destroyed)return;if(this.destroyed=!0,this.bakeToken++,this.envToken++,!this.isReady)this.rejectReady(new DOMException("badgecraft: destroyed before ready","AbortError"));if(Wn(this),this.cleanups.forEach((t)=>t()),this.maps&&this.renderer)this.renderer.releaseBadgeTextures(this.maps);if(this.env&&this.renderer)this.renderer.releaseEnvironment(this.env);this.maps=null,this.env=null,this.fallbackImage=null,this.canvas.remove()}observe(){let t=new ResizeObserver((e)=>{let r=e[e.length-1],n=r.devicePixelContentBoxSize?.[0],i=window.devicePixelRatio||1,o=n?n.inlineSize:Math.round(r.contentRect.width*i),s=n?n.blockSize:Math.round(r.contentRect.height*i);this.resize(o,s)});try{t.observe(this.canvas,{box:"device-pixel-content-box"})}catch{t.observe(this.canvas)}if(this.cleanups.push(()=>t.disconnect()),typeof IntersectionObserver<"u"){let e=new IntersectionObserver((r)=>{if(this.visible=r[r.length-1].isIntersecting,this.visible)this.invalidate()},{rootMargin:"200px"});e.observe(this.canvas),this.cleanups.push(()=>e.disconnect())}}resize(t,e){if(t<=0||e<=0){if(this.host.getClientRects().length>0)requestAnimationFrame(()=>{if(!this.destroyed)this.ensureHostSize()});return}let r=Math.min(1,Gn/Math.max(t,e));if(t=Math.max(1,Math.round(t*r)),e=Math.max(1,Math.round(e*r)),this.canvas.width!==t||this.canvas.height!==e)this.canvas.width=t,this.canvas.height=e,this.dirty=!0;let n=this.targetMapSize();if((!this.maps||bt(n,this.mapSize))&&n!==this.pendingSize&&this.renderer)this.rebuild();else if(!this.renderer&&!this.fallbackImage)this.rebuild();if(this.renderer)this.renderNow();else this.paintFallback()}targetMapSize(){let t=this.resolved.quality;if(t!=="auto")return t;let e=Math.max(this.canvas.width,this.canvas.height)*(1-2*this.resolved.render.padding);return G(Math.ceil(e*1.2/64)*64,256,1024)}async rebuild(){let t=++this.bakeToken;if(this.canvas.width<=0&&this.resolved.quality==="auto")return;let e=this.targetMapSize();this.pendingSize=e;try{let r=await Vn(this.options.svg);if(t!==this.bakeToken||this.destroyed)return;if(!this.renderer){let o=await this.loadFallback(r);if(t!==this.bakeToken||this.destroyed)return;this.fallbackImage=o,this.paintFallback();return}let n=Un(r,this.resolved.bake,e);if(this.maps?.key===n.key)return;let i=await this.renderer.acquireBadgeTextures(n.key,n.bake);if(t!==this.bakeToken||this.destroyed){this.renderer.releaseBadgeTextures(i);return}if(this.maps)this.renderer.releaseBadgeTextures(this.maps);this.maps=i,this.mapSize=e,this.invalidate()}catch(r){if(t===this.bakeToken)this.fail(r)}finally{if(t===this.bakeToken)this.pendingSize=0}}async loadEnvironment(){if(!this.renderer)return;let t=++this.envToken,e=this.resolved.render.environment;try{let r=await this.renderer.acquireEnvironment(e);if(t!==this.envToken||this.destroyed){this.renderer.releaseEnvironment(r);return}if(this.env)this.renderer.releaseEnvironment(this.env);this.env=r,this.invalidate()}catch(r){if(t===this.envToken&&!this.renderer.contextLost)this.fail(r)}}handleContextRestore(){if(this.destroyed)return;this.maps=null,this.env=null,this.mapSize=0,this.loadEnvironment(),this.rebuild()}fail(t){if(this.destroyed)return;let e=t instanceof Error?t:Error(String(t));if(!this.isReady)this.rejectReady(e);if(this.options.onError)this.options.onError(e);else console.error(e)}markReady(){if(this.isReady)return;this.isReady=!0,this.resolveReady(),this.options.onReady?.()}async loadFallback(t){let e=Ft(t);if(!e.hasAttribute("color"))e.setAttribute("color",this.resolved.bake.prepare.color);t=new XMLSerializer().serializeToString(e);let r=URL.createObjectURL(new Blob([t],{type:"image/svg+xml"}));try{let n=new Image;return n.src=r,await n.decode(),n}finally{URL.revokeObjectURL(r)}}paintFallback(){let t=this.fallbackImage;if(!t||this.destroyed)return;let{width:e,height:r}=this.canvas;if(e<=0||r<=0)return;this.ctx.clearRect(0,0,e,r);let i=Math.min(e,r)*(1-2*this.resolved.render.padding)/Math.max(t.naturalWidth,t.naturalHeight),o=t.naturalWidth*i,s=t.naturalHeight*i;this.ctx.drawImage(t,(e-o)/2,(r-s)/2,o,s),this.markReady()}invalidate(){if(this.dirty=!0,!this.destroyed)$n(this)}renderNow(){let t=this.renderer;if(!t){this.paintFallback();return}if(!this.maps||!this.env||this.destroyed||t.contextLost)return;if(this.canvas.width<=0)return;let e=this.resolved.render,r=Math.PI/180;t.draw({width:this.canvas.width,height:this.canvas.height,maps:this.maps.value,env:this.env.value,materials:e.materials,pitch:(this.pitch.x+(e.locked?0:e.pose.pitch))*r,yaw:(this.yaw.x+(e.locked?0:e.pose.yaw))*r,roll:(e.locked?0:e.pose.roll)*r,thickness:e.thickness,edge:e.edge,ao:e.ao,exposure:e.exposure,toneMapping:e.toneMapping,envRotation:e.envRotation,locked:e.locked,lockedColor:se(e.lockedColor),shadow:e.shadow,padding:e.padding,shine:this.shine},this.ctx),this.dirty=!1,this.markReady()}frame(t){if(this.destroyed)return!1;this.time+=t;let e=this.resolved.render,r=Fe(),n=!1,i=this.pitch.x+this.yaw.x*1000+this.shine*1e7;if(!this.drag&&!this.spinning&&!this.coasting){let o=0,s=0;if(this.hover&&e.interaction==="tilt"&&!e.locked){let l=r?e.tiltMax*0.4:e.tiltMax;o=this.hover.y*l,s=this.hover.x*l}else if(e.idle==="float"&&!r&&!e.locked)o=Math.sin(this.time*0.9)*4,s=Math.sin(this.time*0.6+1.3)*7,n=!0;this.pitch.target=o,this.yaw.target=pe(this.yaw.x)+s}if(this.drag)n=!0;else if(this.coasting){if(this.yaw.x+=this.yaw.v*t,this.yaw.v*=Math.exp(-t*1.6),je(this.pitch,t,120,18),Math.abs(this.yaw.v)<gt)this.coasting=!1,this.spinning=!0,this.yaw.target=pe(this.yaw.x);n=!0}else{let o=this.spinning?26:140,s=this.spinning?2*Math.sqrt(o)*0.82:2*Math.sqrt(o)*0.72,l=je(this.pitch,t,o,s),a=je(this.yaw,t,o,s);if(!l&&!a&&this.spinning)this.spinning=!1,this.yaw.x=this.yaw.target=(this.yaw.x%360+360)%360;n=n||l||a}if(e.idle==="shine"&&!r&&!e.locked&&this.shineStart<0){if(this.time%5<t)this.shineStart=this.time;n=!0}if(this.shineStart>=0){let o=(this.time-this.shineStart)/1.3;if(this.shine=o>=1?0:Math.max(0.0001,o),o>=1)this.shineStart=-1;n=!0}if(this.pitch.x+this.yaw.x*1000+this.shine*1e7!==i)this.dirty=!0;if(this.dirty)if(this.renderer)this.renderNow();else this.paintFallback(),this.dirty=!1;return n&&this.visible}stopMotion(){let t=this.drag?.id;if(this.drag=null,t!==void 0&&this.canvas.hasPointerCapture(t))this.canvas.releasePointerCapture(t);this.hover=null,this.coasting=!1,this.spinning=!1,this.pitch.v=this.yaw.v=0,this.pitch.target=0,this.yaw.target=pe(this.yaw.x)}applyInteractionStyle(){let t=this.resolved.render.locked?"none":this.resolved.render.interaction;this.canvas.style.touchAction=t==="drag"?"none":"pan-y",this.canvas.style.cursor=t==="drag"?"grab":""}bindPointer(){let t=this.canvas,e=(s)=>{let l=t.getBoundingClientRect();return{x:G((s.clientX-l.left)/l.width*2-1,-1,1),y:G((s.clientY-l.top)/l.height*2-1,-1,1)}},r=(s)=>{if(this.resolved.render.interaction==="tilt"&&s.pointerType!=="touch")this.hover=e(s),this.invalidate();if(this.drag&&s.pointerId===this.drag.id){let a=s.clientX-this.drag.x,h=s.clientY-this.drag.y,f=performance.now(),c=this.yaw.x;this.yaw.x=this.drag.yaw+a*0.7,this.pitch.x=G(this.drag.pitch+h*0.35,-30,30);let u=Math.max(1,f-this.drag.t)/1000;this.drag.vx=this.drag.vx*0.6+(this.yaw.x-c)/u*0.4,this.drag.t=f,this.yaw.v=0,this.pitch.v=0,this.invalidate()}},n=()=>{this.hover=null,this.invalidate()},i=(s)=>{if(this.drag||s.button!==0||this.resolved.render.interaction!=="drag"||this.resolved.render.locked)return;t.setPointerCapture(s.pointerId),this.spinning=!1,this.coasting=!1,this.drag={id:s.pointerId,x:s.clientX,y:s.clientY,yaw:this.yaw.x,pitch:this.pitch.x,t:performance.now(),vx:0},t.style.cursor="grabbing",this.invalidate()},o=(s)=>{if(!this.drag||s.pointerId!==this.drag.id)return;let l=performance.now()-this.drag.t>80;if(this.yaw.v=l||s.type!=="pointerup"||Fe()?0:G(this.drag.vx,-2400,2400),this.drag=null,t.style.cursor="grab",this.pitch.target=0,Math.abs(this.yaw.v)>gt)this.coasting=!0;else this.spinning=!0,this.yaw.target=pe(this.yaw.x);this.invalidate()};t.addEventListener("pointermove",r),t.addEventListener("pointerleave",n),t.addEventListener("pointerdown",i),t.addEventListener("pointerup",o),t.addEventListener("pointercancel",o),t.addEventListener("lostpointercapture",o),this.cleanups.push(()=>{t.removeEventListener("pointermove",r),t.removeEventListener("pointerleave",n),t.removeEventListener("pointerdown",i),t.removeEventListener("pointerup",o),t.removeEventListener("pointercancel",o),t.removeEventListener("lostpointercapture",o)})}};var jn=["svg","mode","metal","enamel","base","accent","color","frame","rim","outline","fillHoles","relief","environment","environmentRotation","exposure","toneMapping","interaction","tiltMax","pose","idle","locked","lockedColor","shadow","quality","padding","onReady","onError"],rr=new Set(jn);function Pt(t){return{spin:(e)=>t()?.spin(e),glint:()=>t()?.glint(),toDataURL:(e,r)=>t()?.toDataURL(e,r)??"",toBlob:(e,r)=>t()?.toBlob(e,r)??Promise.resolve(null)}}var J=(t)=>t,ee=(t)=>t.trim()===""?void 0:Number(t),Nt=(t)=>t==="auto"?"auto":ee(t),It=(t)=>t!=="false"&&t!=="0",et=(t)=>{try{return JSON.parse(t)}catch{return}},fe=(t)=>t.trim().startsWith("{")?et(t):t,Ut={src:["svg",J],mode:["mode",J],metal:["metal",fe],enamel:["enamel",fe],base:["base",fe],accent:["accent",fe],color:["color",J],frame:["frame",fe],rim:["rim",ee],outline:["outline",Nt],"fill-holes":["fillHoles",It],relief:["relief",et],environment:["environment",fe],"environment-rotation":["environmentRotation",ee],exposure:["exposure",ee],"tone-mapping":["toneMapping",J],interaction:["interaction",J],"tilt-max":["tiltMax",ee],pose:["pose",et],idle:["idle",J],locked:["locked",It],"locked-color":["lockedColor",J],shadow:["shadow",ee],quality:["quality",Nt],padding:["padding",ee]};function Yn(){return class extends HTMLElement{constructor(){super();this.badge=null,this.handle=Pt(()=>this.badge),this.extra={},this.generatedLabel=null,this.ready=new Promise((n,i)=>{this.readyResolve=n,this.readyReject=i});let e=this.attachShadow({mode:"open"}),r=document.createElement("style");r.textContent=`:host{display:inline-block;position:relative;width:${ye}px;height:${ye}px}:host([hidden]){display:none}div{width:100%;height:100%}`,this.container=document.createElement("div"),this.container.setAttribute("part","badge"),e.append(r,this.container),this.mutations=new MutationObserver((n)=>{if(n.some((i)=>i.target!==this||i.type!=="attributes"))this.sync()}),this.ready.catch(()=>{})}static get observedAttributes(){return[...Object.keys(Ut),"alt"]}get options(){return this.extra}set options(e){this.extra={...e},this.sync()}connectedCallback(){if(Object.prototype.hasOwnProperty.call(this,"options")){let e=this.options;delete this.options,this.extra={...e}}if(!this.hasAttribute("role"))this.setAttribute("role","img");this.sync()}disconnectedCallback(){this.mutations.disconnect(),queueMicrotask(()=>{if(!this.isConnected&&this.badge)this.badge.destroy(),this.badge=null})}attributeChangedCallback(){this.sync()}spin(e){this.handle.spin(e)}glint(){this.handle.glint()}toDataURL(e,r){return this.handle.toDataURL(e,r)}toBlob(e,r){return this.handle.toBlob(e,r)}sync(){if(!this.isConnected)return;this.mutations.disconnect();let e={childList:!0,subtree:!0,characterData:!0,attributes:!0};this.mutations.observe(this,e);let r=this.querySelector("template");if(r)this.mutations.observe(r.content,e);let n=this.collect(r);if(!n){this.badge?.destroy(),this.badge=null;return}if(this.badge)this.badge.setOptions(n);else this.createBadge(n)}createBadge(e){let r=new Lt(this.container,e);this.badge=r,r.ready.then(this.readyResolve,this.readyReject)}collect(e){let r=this.getAttribute("alt"),n=this.getAttribute("aria-label");if(n===null||n===this.generatedLabel){if(r!==n)if(r===null)this.removeAttribute("aria-label");else this.setAttribute("aria-label",r);this.generatedLabel=r}let i={};for(let[o,[s,l]]of Object.entries(Ut)){let a=this.getAttribute(o);if(a!==null){let h=l(a);if(h!==void 0&&!(typeof h==="number"&&Number.isNaN(h)))i[s]=h}}if(Object.assign(i,this.extra),i.svg===void 0){let o=this.querySelector("svg")??e?.content.querySelector("svg");if(o)i.svg=new XMLSerializer().serializeToString(o);else if(e)i.svg=e.innerHTML.trim()||void 0}if(i.svg===void 0)return null;return i.onReady=()=>{this.dispatchEvent(new CustomEvent("ready")),this.extra.onReady?.()},i.onError=(o)=>{this.dispatchEvent(new CustomEvent("error",{detail:o})),this.extra.onError?.(o)},i}}}function _t(t="badge-craft"){if(typeof customElements>"u")return;let e=customElements.get(t);if(e)return e;let r=Yn();return customElements.define(t,r),r}_t();})();
