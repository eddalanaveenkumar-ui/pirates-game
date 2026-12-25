import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Full-quality character construction adapted from the supplied pirate.html.
 * The original reference's renderer, orbit controls, file-drop UI and playback
 * UI are intentionally replaced by the game integration in pirate.js.
 */
export function createPirateCharacter() {
const V=(x=0,y=0,z=0)=>new THREE.Vector3(x,y,z);
const {sin,cos,max,min,abs,sign,exp,PI}=Math;
const clamp=THREE.MathUtils.clamp, lerp=THREE.MathUtils.lerp;
const TEX=512;
const smooth=x=>x*x*(3-2*x);
const ease=x=>smooth(clamp(x,0,1));
const hash=(x,y)=>{const s=sin(x*127.1+y*311.7)*43758.5453; return s-Math.floor(s);};
function noise(u,v,f){
  const x=u*f,y=v*f,i=Math.floor(x),j=Math.floor(y),a=smooth(x-i),b=smooth(y-j);
  const h=(p,q)=>hash(p%f,q%f);
  return lerp(lerp(h(i,j),h(i+1,j),a),lerp(h(i,j+1),h(i+1,j+1),a),b);
}
function canvasTex(fill,size=TEX){
  const c=document.createElement('canvas'); c.width=c.height=size;
  const g=c.getContext('2d'), d=g.createImageData(size,size);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++) d.data.set(fill(x,y),(y*size+x)*4);
  g.putImageData(d,0,0);
  const t=new THREE.CanvasTexture(c);
  t.wrapS=t.wrapT=THREE.RepeatWrapping; t.anisotropy=8; return t;
}
function fabric(hex,{weave=0,crease=1,grain=1,wear=.5,stripes=false,rough=.85,metal=0,strength=2.5}={}){
  const H=new Float32Array(TEX*TEX), D=new Float32Array(TEX*TEX);
  for(let y=0;y<TEX;y++)for(let x=0;x<TEX;x++){
    const u=x/TEX,v=y/TEX,i=y*TEX+x;
    const fine=noise(u,v,128), mid=noise(u,v,24), big=noise(u,v,5);
    H[i]=weave*sin(x*PI/3)*sin(y*PI/3)*.5 + grain*fine*.7 + crease*(1-abs(noise(u,v,9)*2-1))**4*2.5 + mid*.6;
    D[i]=1+wear*((big-.5)*.7+(mid-.5)*.4)+(fine-.5)*.2;
  }
  const c=new THREE.Color(hex).convertLinearToSRGB();
  const map=canvasTex((x,y)=>{
    const i=y*TEX+x; let r=c.r,g=c.g,b=c.b;
    if(stripes&&(x%96<16||(x%96>28&&x%96<34))){r*=.65;g*=.3;b*=.28;}
    return [r*255*D[i],g*255*D[i],b*255*D[i],255];
  });
  map.colorSpace=THREE.SRGBColorSpace;
  const at=(x,y)=>H[((y+TEX)%TEX)*TEX+(x+TEX)%TEX];
  const normalMap=canvasTex((x,y)=>{
    const n=V((at(x-1,y)-at(x+1,y))*strength,(at(x,y+1)-at(x,y-1))*strength,2).normalize();
    return [n.x*127+128,n.y*127+128,n.z*127+128,255];
  });
  map.repeat.set(1.5,1.5); normalMap.repeat.set(1.5,1.5);
  return new THREE.MeshStandardMaterial({map,normalMap,roughness:rough,metalness:metal,envMapIntensity:.6,side:THREE.DoubleSide});
}
const M={
  coat:fabric('#3a2b22',{weave:.8,wear:.9,rough:.92}),
  pants:fabric('#2c2521',{weave:1,rough:.95}),
  shirt:fabric('#cdbfa4',{weave:.6,wear:.35}),
  leather:fabric('#402a1a',{grain:1.6,crease:1.4,wear:1,rough:.48}),
  boot:fabric('#38291e',{grain:1.5,crease:1.8,wear:1.2,rough:.6}),
  skin:fabric('#a9765a',{crease:.05,grain:.5,wear:.15,rough:.55,strength:.8}),
  sash:fabric('#c4ae8e',{weave:1,stripes:true,wear:.8}),
  red:fabric('#74271f',{weave:.8}),
  metal:fabric('#94805c',{grain:2,crease:.3,wear:1,rough:.4,metal:.95}),
  hair:fabric('#1d120c',{grain:2,rough:.7}),
  felt:fabric('#2b1e16',{grain:2,wear:1,rough:.9})
};

/* ---------- Skeleton ---------- */
const char = new THREE.Group();
const scene = char; // character-local cloth and hair live with the avatar
const bones=[], B={}, W={};
function bone(name,parent,x,y,z=0){
  const b=new THREE.Bone(); b.name=name; W[name]=V(x,y,z);
  b.position.copy(W[name]); if(parent){b.position.sub(W[parent]); B[parent].add(b);} else char.add(b);
  B[name]=b; bones.push(b);
}
bone('hips',null,0,1); bone('spine','hips',0,1.12); bone('chest','spine',0,1.3);
bone('neck','chest',0,1.52); bone('head','neck',0,1.6);
for(const [s,k] of [['L',1],['R',-1]]){
  bone('arm'+s,'chest',.21*k,1.44); bone('fore'+s,'arm'+s,.3*k,1.18); bone('hand'+s,'fore'+s,.37*k,.93);
  bone('leg'+s,'hips',.1*k,.96); bone('shin'+s,'leg'+s,.11*k,.53); bone('foot'+s,'shin'+s,.12*k,.09);
}
char.updateMatrixWorld(true);
const skeleton=new THREE.Skeleton(bones);

/* ---------- Skinned meshes: rings are [x,y,z,rx,rz,boneA,boneB,weightB] ---------- */
function skin(rings,material,seg=40){
  rings.sort((a,b)=>a[1]-b[1]);
  const p=[],uv=[],si=[],sw=[],idx=[];
  rings.forEach(([x,y,z,rx,rz,a,b=a,w=0],r)=>{
    for(let i=0;i<=seg;i++){
      const t=i/seg*PI*2, fold=1+(material===M.skin?0:.025*sin(t*7+y*31)*sin(y*47));
      p.push(x+cos(t)*rx*fold,y,z+sin(t)*rz*fold); uv.push(i/seg,y*2);
      si.push(bones.indexOf(B[a]),bones.indexOf(B[b]),0,0); sw.push(1-w,w,0,0);
      if(i<seg&&r<rings.length-1){const n=r*(seg+1)+i,m=n+seg+1; idx.push(n,m,n+1,n+1,m,m+1);}
    }
  });
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(si,4));
  g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(sw,4));
  g.setIndex(idx); g.computeVertexNormals();
  const m=new THREE.SkinnedMesh(g,material);
  m.castShadow=m.receiveShadow=true; m.frustumCulled=false;
  char.add(m); m.bind(skeleton); return m;
}
skin([[0,.92,0,.155,.11,'hips'],[0,1.04,0,.15,.11,'hips','spine',.3],[0,1.15,0,.145,.105,'spine'],
  [0,1.27,0,.165,.12,'spine','chest',.6],[0,1.39,0,.195,.125,'chest'],[0,1.47,0,.195,.1,'chest'],
  [0,1.52,0,.09,.075,'chest','neck',.3],[0,1.53,0,.01,.01,'neck']],M.coat);
skin([[0,1.48,0,.058,.058,'neck'],[0,1.54,0,.052,.053,'neck','head',.4],[0,1.59,-.003,.051,.053,'head'],[0,1.63,-.006,.048,.05,'head']],M.skin);
for(const [s,k] of [['L',1],['R',-1]]){
  const a='arm'+s,f='fore'+s,h='hand'+s,l='leg'+s,n='shin'+s,ft='foot'+s;
  skin([[.15*k,1.485,0,.01,.01,'chest'],[.19*k,1.465,0,.075,.075,'chest',a,.6],[.23*k,1.39,0,.07,.07,a],
    [.28*k,1.23,0,.056,.058,a],[.30*k,1.18,0,.056,.058,a,f,.5],[.32*k,1.12,0,.058,.06,f],
    [.34*k,1.05,0,.066,.07,f]],M.coat);
  skin([[.335*k,1.065,0,.084,.086,f],[.357*k,.975,0,.095,.096,f]],M.coat);
  skin([[.35*k,1.01,0,.045,.045,f],[.367*k,.94,0,.035,.033,f,h,.6]],M.shirt);
  skin([[.1*k,1,0,.085,.095,'hips'],[.1*k,.9,0,.09,.095,'hips',l,.7],[.105*k,.72,0,.075,.078,l],
    [.11*k,.56,0,.06,.064,l,n,.3],[.11*k,.5,0,.06,.064,l,n,.7],[.115*k,.4,0,.062,.066,n]],M.pants);
  skin([[.12*k,.02,0,.058,.07,ft],[.12*k,.1,0,.058,.064,n,ft,.6],[.117*k,.24,0,.064,.07,n],
    [.115*k,.43,0,.072,.076,n]],M.boot);
  skin([[.116*k,.36,0,.09,.095,n],[.113*k,.49,0,.1,.106,n]],M.boot);
}

/* ---------- Geometry helpers ---------- */
function add(b,geo,m,pos,rot=[0,0,0],scale=[1,1,1]){
  const o=new THREE.Mesh(geo,m); o.position.set(...pos).sub(W[b]);
  o.rotation.set(...rot); o.scale.set(...scale); o.castShadow=true; B[b].add(o); return o;
}
const S=r=>new THREE.SphereGeometry(r,24,18), Box=(x,y,z)=>new THREE.BoxGeometry(x,y,z);
const Cyl=(a,b,h,s=16)=>new THREE.CylinderGeometry(a,b,h,s), Tor=(r,t)=>new THREE.TorusGeometry(r,t,8,24);
function tube(b,pts,r,m){
  const curve=new THREE.CatmullRomCurve3(pts.map(p=>V(...p).sub(W[b])));
  const o=new THREE.Mesh(new THREE.TubeGeometry(curve,24,r,8),m); o.castShadow=true; B[b].add(o);
}
function geom(p,idx,uv){
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx); g.computeVertexNormals(); return g;
}
function grid(cols,rows,fn){
  const p=[],uv=[],idx=[];
  for(let j=0;j<=rows;j++)for(let i=0;i<=cols;i++){
    p.push(...fn(i/cols,j/rows)); uv.push(i/cols,j/rows);
    if(i<cols&&j<rows){const a=j*(cols+1)+i,b=a+cols+1; idx.push(a,a+1,b,b,a+1,b+1);}
  }
  return geom(p,idx,uv);
}
function ribbon(b,pts,width,m,closed=false){
  const curve=new THREE.CatmullRomCurve3(pts.map(p=>V(...p)),closed);
  const g=grid(64,2,(u,v)=>{
    const p=curve.getPointAt(u), t=curve.getTangentAt(u), out=V(p.x,0,p.z).normalize();
    const side=t.cross(out).normalize();
    return p.addScaledVector(side,(v-.5)*width).addScaledVector(out,v===.5?.006:0).toArray();
  });
  add(b,g,m,[0,0,0]);
  for(const e of [-.5,.5]){
    const edge=Array.from({length:40},(_,i)=>{
      const u=i/(closed?40:39), at=u%1||(i?1:0), p=curve.getPointAt(at), t=curve.getTangentAt(at);
      return p.addScaledVector(t.cross(V(p.x,0,p.z).normalize()).normalize(),e*width).toArray();
    });
    tube(b,edge,.0022,m);
  }
}

/* ================= HEAD ================= */
const hc=V(0,1.67,0);
// side profile: [height, front z, back z, centre z, half width]
const PROFILE=[[-.110,.054,.030,.042,.014],[-.104,.076,0,.035,.031],[-.092,.084,-.015,.028,.044],
  [-.075,.081,-.030,.018,.054],[-.056,.082,-.048,.012,.060],[-.035,.083,-.070,.005,.066],[-.012,.083,-.086,0,.070],
  [.008,.082,-.093,0,.071],[.028,.088,-.098,0,.072],[.055,.085,-.100,0,.074],[.080,.073,-.093,0,.069],
  [.100,.050,-.073,-.005,.055],[.112,.022,-.048,-.01,.034],[.117,-.01,-.014,-.012,.001]];
const Y0=PROFILE[0][0], Y1=PROFILE[PROFILE.length-1][0];
function profile(y){
  const P=PROFILE, last=P.length-1; let i=0;
  while(i<last-1&&y>P[i+1][0]) i++;
  const a=P[i], b=P[i+1], h=b[0]-a[0], t=clamp((y-a[0])/h,0,1), t2=t*t, t3=t2*t;
  return [1,2,3,4].map(c=>{
    const slope=k=>{const p=P[max(k-1,0)], n=P[min(k+1,last)]; return (n[c]-p[c])/(n[0]-p[0]);};
    return (2*t3-3*t2+1)*a[c]+(t3-2*t2+t)*h*slope(i)+(-2*t3+3*t2)*b[c]+(t3-t2)*h*slope(i+1);
  });
}
const G=(x,y,cx,cy,sx,sy)=>exp(-(((x-cx)/sx)**2)-(((y-cy)/sy)**2));
const pair=(x,y,cx,cy,sx,sy)=>G(abs(x),y,cx,cy,sx,sy);
function nose(x,y){
  const t=clamp((.02-y)/.048,0,1);
  let h=.002+.016*t**1.3;
  if(y>.02) h*=exp(-(((y-.02)/.01)**2));
  if(y<-.028) h*=exp(-(((y+.028)/.0065)**2));
  return h*exp(-((x/(.0062+.0032*t))**2));
}
const relief=(x,y)=>
  nose(x,y) +.0075*pair(x,y,.0125,-.027,.0065,.0065)
  -.0095*pair(x,y,.031,.009,.017,.012) +.003*pair(x,y,.03,.029,.024,.007)
  +.004*pair(x,y,.047,-.012,.018,.014) -.0028*pair(x,y,.046,-.05,.018,.02)
  -.001*G(x,y,0,-.042,.0035,.007) +.0045*G(x,y,0,-.0505,.018,.0045)
  -.0035*G(x,y,0,-.056,.022,.0022) +.0048*G(x,y,0,-.0625,.016,.0045)
  -.003*G(x,y,0,-.072,.016,.0045) +.003*G(x,y,0,-.089,.018,.012);
const EX=.031, EY=.008, EZ=.0562;
function surf(th,y){
  const [zf,zb,zc,w]=profile(y), s=sin(th), c=cos(th), n=c>0?2.35:2;
  const x=sign(s)*abs(s)**(2/n)*max(w,.0005);
  let z=zc+sign(c)*abs(c)**(2/n)*(c>0?zf-zc:zc-zb);
  if(c>0){
    z+=relief(x,y)*ease(c*3);
    const d=(abs(x)-EX)**2+(y-EY)**2, r=.0137;           // lids wrap the eyeball
    if(d<r*r) z=max(z,EZ+Math.sqrt(r*r-d));
  }
  return [x,y,z];
}
function faceZ(x,y){
  const w=profile(y)[3];
  return surf(sign(x)*Math.asin(min(1,(abs(x)/w)**(2.35/2))),y)[2];
}
const onFace=(x,y,o=0)=>[x,hc.y+y,faceZ(x,y)+o];
function eyeOpen(x,y){
  const u=(abs(x)-EX)/.0118; if(abs(u)>=1) return false;
  const v=y-EY-.0009*u, a=1-u*u;
  return v<.0045*a**.8 && v>-.0029*a;
}

/* painted face texture */
function paintFace(){
  const size=1024; let row=-1, w=0;
  const mix=(c,d,a)=>{a=clamp(a,0,1); for(let i=0;i<3;i++) c[i]+=(d[i]-c[i])*a;};
  const line=(d,t)=>exp(-((d/t)**2));
  const t=canvasTex((i,j)=>{
    const u=(i+.5)/size, v=1-(j+.5)/size, th=(u-.5)*PI*2, y=Y0+v*(Y1-Y0);
    if(j!==row){row=j; w=profile(y)[3];}
    const s=sin(th), co=cos(th), x=sign(s)*abs(s)**(2/(co>0?2.35:2))*w, ax=abs(x);
    const n1=noise(u,v,48), n2=noise(u,v,160), n3=hash(i,j);
    const c=[170,119,92];
    mix(c,[140,92,70],(noise(u,v,14)-.4)*.8);
    mix(c,[186,136,106],(n1-.5)*.7);
    mix(c,[128,82,62],(n2-.62)*1.2);
    const bright=1+(n3-.5)*.09; c[0]*=bright; c[1]*=bright; c[2]*=bright;
    if(co>0){
      mix(c,[166,90,72],.4*pair(x,y,.043,-.018,.02,.017)+.35*G(x,y,0,-.026,.012,.01));
      mix(c,[116,76,66],.45*pair(x,y,.03,-.002,.014,.0055));          // under eyes
      mix(c,[70,42,32],.55*pair(x,y,.031,.013,.017,.0065));           // lids / eyeliner
      mix(c,[45,26,20],.7*pair(x,y,.031,.0075,.0145,.0058));
      if(ax>.017&&ax<.047) mix(c,[82,50,38],.6*line(y-(.0178-((ax-.032)/.026)**2*.008),.0009));
      if(ax>.007&&ax<.055){                                            // brows
        const q=(ax-.007)/.048, by=.0245+.0075*sin(q*PI*.8), thick=.0036*(1-q*.65);
        const streak=noise(u*4%1,v,220);
        mix(c,[32,20,14],line(y-by,thick)*(.45+streak*.9)*ease((ax-.007)/.008)*ease((.055-ax)/.008));
      }
      mix(c,[58,30,24],.9*pair(x,y,.0072,-.0335,.0036,.002));          // nostrils
      mix(c,[120,76,60],.5*pair(x,y,.019,-.03,.0022,.007));            // nose crease
      mix(c,[125,82,66],.3*pair(x,y,.027,-.047,.004,.014));            // smile line
      // stubble, moustache, goatee
      const jawMask=ease((-.033-y)/.02);
      mix(c,[62,48,42],jawMask*(.22+(n3>.66?.4:0)));
      const mx=ax/.033, my=-.0455-mx*mx*.011;
      if(mx<1) mix(c,[34,22,16],line(y-my,.0042*(1-mx*.45))*(.5+n2*.7));
      mix(c,[34,22,16],(G(x,y,0,-.074,.0065,.0065)+G(x,y,0,-.097,.022,.012))*(.5+n2*.9));
      // lips
      if(ax<.0245){
        const q=1-(x/.0245)**2;
        const top=-.056+.0072*q**.8-.0016*G(x,0,0,0,.0045,1), bot=-.056-.0092*q**.9;
        const up=ease((top-y)/.0012)*ease((y+.056)/.0008), low=ease((y-bot)/.0016)*ease((-.056-y)/.0008);
        mix(c,[132,72,64],up*.85); mix(c,[154,86,76],low*.85);
        mix(c,[190,128,112],.35*G(x,y,0,-.0622,.009,.0018));
        mix(c,[116,66,58],(up+low)*(noise(u*3%1,v*.25,300)-.55));
        mix(c,[62,28,24],.95*line(y+.056-.0006*cos(x*260),.0009)*ease(q*4));
      }
    }
    // scalp and hair at sides and back
    const side=ease((abs(th)-1.62+max(0,y)*1.5)/.18)*ease((y+.05)/.025);
    const top=ease((y-.078-.01*co+(noise(u,v,90)-.5)*.012)/.008);
    mix(c,[30,20,14],max(side,top)*(.85+n2*.3));
    return [c[0],c[1],c[2],255];
  },size);
  t.colorSpace=THREE.SRGBColorSpace;
  t.wrapT=THREE.ClampToEdgeWrapping; return t;
}
const pores=M.skin.normalMap.clone(); pores.repeat.set(5,3); pores.needsUpdate=true;
const faceMat=new THREE.MeshPhysicalMaterial({map:paintFace(),normalMap:pores,normalScale:new THREE.Vector2(.28,.28),
  roughness:.56,sheen:.25,sheenRoughness:.6,sheenColor:0x7a2c1c,specularIntensity:.45,envMapIntensity:.65});
{
  const COLS=280, ROWS=260;
  const g=grid(COLS,ROWS,(u,v)=>surf((u-.5)*PI*2,Y0+v*(Y1-Y0)));
  const p=g.attributes.position, src=g.index.array, keep=[];
  for(let i=0;i<src.length;i+=3){
    const a=src[i],b=src[i+1],c=src[i+2];
    const x=(p.getX(a)+p.getX(b)+p.getX(c))/3, y=(p.getY(a)+p.getY(b)+p.getY(c))/3, z=p.getZ(a);
    if(!(z>.03&&eyeOpen(x,y))) keep.push(a,b,c);
  }
  g.setIndex(keep);
  add('head',g,faceMat,hc.toArray()).receiveShadow=true;
}

/* eyes and eyelids */
const sclera=new THREE.MeshPhysicalMaterial({color:0xb7a89c,roughness:.3,clearcoat:1,clearcoatRoughness:.05});
const iris=new THREE.MeshPhysicalMaterial({color:0x3a1e0c,roughness:.25,clearcoat:1,clearcoatRoughness:.02});
const pupil=new THREE.MeshPhysicalMaterial({color:0x040202,roughness:.1,clearcoat:1});
const lidMat=new THREE.MeshStandardMaterial({color:0x6b4233,roughness:.6});
const cap=(r,a)=>new THREE.SphereGeometry(r,40,12,0,PI*2,0,a).rotateX(PI/2);
for(const k of [-1,1]){
  const pos=[EX*k,hc.y+EY,EZ];
  add('head',S(.0125),sclera,pos);
  add('head',cap(.01258,.47),iris,pos,[0,-.02*k,0]);
  add('head',cap(.01265,.19),pupil,pos,[0,-.02*k,0]);
  add('head',S(.0007),new THREE.MeshBasicMaterial({color:0xffffff}),[EX*k+.0018,hc.y+EY+.0022,EZ+.0125]);
  for(const top of [true,false]){
    const pts=Array.from({length:13},(_,i)=>{
      const u=i/6-1, a=1-u*u, x=(EX+u*.0118)*k;
      const y=EY+.0009*u+(top?.0045*a**.8:-.0029*a);
      return onFace(x,y,-.0001);
    });
    tube('head',pts,top?.00095:.00065,lidMat);
  }
}

/* fine facial hair, merged into one mesh */
{
  const list=[];
  const strand=(a,b,r)=>list.push(new THREE.TubeGeometry(new THREE.LineCurve3(V(...a),V(...b)),2,r,4));
  for(let i=0;i<900;i++){
    const k=i%2?1:-1, r=hash(i,1), q=hash(i,2);
    if(i<320){          // moustache
      const x=r*.028, y=-.044-(x/.033)**2*.011+(q-.5)*.005;
      strand(onFace(x*k,y,.0002),onFace((x+.0065)*k,y-.0016-x*.09,.0018),.00032);
    }else if(i<600){    // eyebrows
      const t=r, x=.009+t*.044, y=.0245+.0075*sin(t*PI*.8)+(q-.5)*.0048*(1-t*.6);
      strand(onFace(x*k,y,.0001),onFace((x+.0055)*k,y+.0022*(1-t*1.6),.0009),.0002);
    }else{              // goatee
      const x=(r-.5)*.036, y=-.086-q*.019;
      strand(onFace(x,y),onFace(x*.9,y-.008,.0045),.0004);
    }
  }
  add('head',mergeGeometries(list),M.hair,[0,0,0]);
}
for(const k of [-1,1]){   // beard braids and ears
  tube('head',[onFace(.009*k,-.099,-.002),[.013*k,1.545,.085],[.017*k,1.505,.093]],.0036,M.hair);
  for(const [y,z] of [[1.548,.085],[1.528,.089],[1.505,.093]]) add('head',S(.0055),M.metal,[.0148*k,y,z]);
  add('head',new THREE.TorusGeometry(.015,.005,12,32),M.skin,[.072*k,1.664,-.014],[0,PI/2-.3*k,-.12*k],[.75,1.25,1]);
  add('head',S(.012),M.skin,[.07*k,1.662,-.014],[0,0,0],[.35,1.3,.9]);
  add('head',Tor(.009,.0016),M.metal,[.074*k,1.638,-.01],[0,PI/2,0]);
}

/* ---------- Bandana and tricorn hat ---------- */
function shell(th,y,o){
  const p=surf(th,y), zc=profile(y)[2], n=V(p[0],0,p[2]-zc).normalize();
  return [p[0]+n.x*o, y+o*ease((y-.07)/.045), p[2]+n.z*o];
}
add('head',grid(160,30,(u,v)=>{
  const th=(u-.5)*PI*2, edge=.022+.042*(cos(th)+1)/2;
  return shell(th,lerp(edge,Y1,v),.0035+.0008*sin(th*23)*sin(v*9));
}),M.red,hc.toArray());
tube('head',Array.from({length:65},(_,i)=>{
  const th=(i/64-.5)*PI*2, p=shell(th,.022+.042*(cos(th)+1)/2,.004);
  return [p[0],p[1]+hc.y,p[2]];
}),.0028,M.red);
add('head',grid(8,16,(u,v)=>[(u-.5)*.055+v*.015,1.71-v*.29,-.135-.012*sin(u*PI*3)-.01*sin(v*6)]),M.red,[0,0,0]);
{
  const rimPt=(a,u)=>{const lift=(1-cos(3*a))/2, r=.092+u*(.08+.055*cos(3*a));
    return [sin(a)*r, 1.75+u*u*.09*lift+.01*cos(a)*u, cos(a)*r-.006];};
  for(const off of [0,.007]) add('head',grid(120,10,(s,u)=>{const p=rimPt(s*PI*2,u); p[1]+=off; return p;}),M.felt,[0,0,0]);
  const edge=Array.from({length:121},(_,i)=>{const p=rimPt(i/120*PI*2,1); p[1]+=.0035; return p;});
  tube('head',edge,.0065,M.leather);
  const prof=[[.097,0],[.097,.025],[.092,.055],[.072,.076],[.036,.085],[0,.082]].map(p=>new THREE.Vector2(...p));
  add('head',new THREE.LatheGeometry(prof,64),M.felt,[0,1.75,-.008],[0,0,0],[1,1,1.06]);
  add('head',new THREE.CylinderGeometry(.099,.099,.02,64,1,true),M.leather,[0,1.763,-.008],[0,0,0],[1,1,1.06]);
}

/* ---------- Jointed hands ---------- */
function limb(b,a,c,r1,r2,m){
  const d=c.clone().sub(a);
  const o=add(b,new THREE.CylinderGeometry(r2,r1,d.length(),12,1,true),m,a.clone().lerp(c,.5).toArray());
  o.quaternion.setFromUnitVectors(V(0,1,0),d.normalize());
  add(b,S(r2),m,c.toArray());
}
for(const [s,k] of [['L',1],['R',-1]]){
  const h='hand'+s;
  add(h,S(.034),M.skin,[.378*k,.895,.002],[0,0,.22*k],[.48,1.3,1.08]);
  limb(h,V(.366*k,.945,0),V(.376*k,.905,0),.026,.024,M.skin);
  [.027,.009,-.009,-.026].forEach((z,i)=>{
    let p=V(.386*k,.862,z); add(h,S(.0098),M.skin,p.toArray());
    const len=[.032,.037,.034,.027][i];
    for(let j=0;j<3;j++){
      const a=.05+j*.28+i*.05, q=p.clone().add(V(-k*sin(a),-cos(a),0).multiplyScalar(len*(1-j*.18)));
      limb(h,p,q,.0092-j*.001,.0082-j*.001,M.skin);
      if(j===0&&i!==3) add(h,Tor(.0093,.0024),M.metal,p.clone().lerp(q,.5).toArray(),[PI/2,0,0]);
      p=q;
    }
  });
  const t0=V(.368*k,.905,.028), t1=V(.366*k,.873,.05), t2=V(.364*k,.847,.052);
  limb(h,t0,t1,.014,.0105,M.skin); limb(h,t1,t2,.0105,.0085,M.skin);
}

/* ---------- Shaped boots ---------- */
function loft(x0,sec,base,m,b){
  const curve=new THREE.CatmullRomCurve3(sec.map(([z,w,h])=>V(z,w,h)));
  add(b,grid(32,40,(u,v)=>{
    const p=curve.getPoint(v), t=u*PI*2, c=cos(t), s=sin(t), e=abs(v-.5)>.499?0:1;
    return [x0+sign(c)*abs(c)**.8*p.y*e, base+(s>0?s**.8*p.z*e:0), p.x];
  }),m,[0,0,0]);
}
for(const [s,k] of [['L',1],['R',-1]]){
  const x=.12*k, f='foot'+s;
  loft(x,[[-.072,.001,.001],[-.068,.045,.075],[-.03,.062,.115],[.03,.06,.105],[.09,.062,.066],[.14,.052,.05],[.168,.001,.001]],.022,M.boot,f);
  loft(x,[[-.078,.001,.001],[-.072,.052,.013],[0,.064,.013],[.09,.068,.013],[.15,.055,.013],[.175,.001,.001]],.012,M.leather,f);
  add(f,Box(.085,.016,.06),M.leather,[x,.008,-.038]);
  ribbon('shin'+s,Array.from({length:8},(_,i)=>{const a=i/8*PI*2; return [x+cos(a)*.074,.15,sin(a)*.081];}),.022,M.leather);
  add('shin'+s,Tor(.016,.004),M.metal,[x,.15,.089]);
}

/* ---------- Coat details, straps, belts, weapons ---------- */
const ring=(y,rx,rz,tilt=0)=>Array.from({length:12},(_,i)=>{const a=i/12*PI*2; return [sin(a)*rx,y+sin(a)*tilt,cos(a)*rz];});
ribbon('hips',ring(1.08,.166,.126),.048,M.leather,true);
ribbon('hips',ring(1.035,.168,.128,.012),.03,M.sash,true);
ribbon('hips',ring(.99,.174,.134,-.03),.028,M.leather,true);
ribbon('chest',[[-.17,1.475,.075],[-.1,1.41,.135],[0,1.3,.142],[.09,1.2,.127],[.15,1.12,.09]],.046,M.leather);
ribbon('chest',[[-.17,1.475,-.085],[-.07,1.38,-.137],[.05,1.25,-.136],[.15,1.12,-.095]],.046,M.leather);
function buckle(b,pos,w,h,rz=0){
  const s=new THREE.Shape(), rect=(p,w,h)=>{p.moveTo(-w,-h); p.lineTo(w,-h); p.lineTo(w,h); p.lineTo(-w,h); p.closePath();};
  rect(s,w,h); const hole=new THREE.Path(); rect(hole,w*.65,h*.62); s.holes.push(hole);
  add(b,new THREE.ExtrudeGeometry(s,{depth:.006,bevelSize:.003,bevelThickness:.003}),M.metal,pos,[0,0,rz]);
  add(b,Box(w*1.6,.005,.005),M.metal,[pos[0],pos[1],pos[2]+.008],[0,0,rz]);
}
buckle('chest',[-.075,1.385,.147],.03,.036,.7);
buckle('hips',[0,1.075,.138],.042,.033);
for(const [a,b,c,m,z] of [[[0,1.25],[-.062,1.5],[.062,1.5],M.shirt,.132],[[0,1.36],[-.032,1.5],[.032,1.5],M.skin,.135]]){
  add('chest',geom([a[0],a[1],z,c[0],c[1],z-.035,b[0],b[1],z-.035],[0,1,2],[.5,0,1,1,0,1]),m,[0,0,0]);
}
for(const k of [-1,1]){
  add('chest',grid(4,20,(u,v)=>[k*(.008+v*.058+u*(.012+.042*sin(v*PI*.85))), 1.23+v*.285, .141-v*v*.048-u*.006]),M.coat,[0,0,0]);
  tube('chest',[[.008*k,1.23,.142],[.04*k,1.38,.133],[.066*k,1.515,.094]],.0028,M.leather);
  add('hips',Box(.075,.028,.01),M.coat,[.105*k,.955,.133],[0,.5*k,0]);
  add('hips',S(.008),M.metal,[.108*k,.95,.141]);
  for(let i=0;i<5;i++) add(i<3?'chest':'spine',S(.01),M.metal,[.085*k,1.38-i*.065,.118-i*.003]);
  for(let i=0;i<3;i++) add('fore'+(k>0?'L':'R'),S(.009),M.metal,[(.33+i*.008)*k,1.04-i*.022,.088]);
}
add('hips',Cyl(.012,.014,.19),M.metal,[-.065,1.12,.155],[0,0,PI/2-.25]);
add('hips',Box(.05,.11,.03),M.leather,[.035,1.075,.158],[0,0,.7]);
tube('hips',[[-.18,1,-.02],[-.25,.75,-.07],[-.29,.48,-.14]],.018,M.leather);

/* ---------- Physics: cloth and hair ---------- */
const colliders=[['hips','spine',.155],['spine','neck',.14],['legL','shinL',.1],['legR','shinR',.1],
  ['shinL','footL',.11],['shinR','footR',.11],['head','head',.11]].map(([a,b,r])=>({a,b,r,A:V(),Bp:V()}));
const tmp=V(),ab=V();
function collide(p){
  for(const c of colliders){
    ab.subVectors(c.Bp,c.A);
    const t=clamp(tmp.subVectors(p,c.A).dot(ab)/(ab.lengthSq()||1),0,1);
    tmp.copy(c.A).addScaledVector(ab,t); const d=p.distanceTo(tmp);
    if(d<c.r) p.sub(tmp).multiplyScalar(c.r/(d||1)).add(tmp);
  }
  if(p.y<.012) p.y=.012;
}
class Verlet{
  constructor(b){this.bone=b; this.pts=[]; this.links=[];}
  point(world,pin=false,memory=0){
    const p={p:world.clone(),o:world.clone(),local:world.clone().sub(W[this.bone]),pin,memory};
    this.pts.push(p); return p;
  }
  link(a,b,k=1){this.links.push([a,b,a.p.distanceTo(b.p),k]);}
  step(){
    // The reference simulates in character space. Remove the game avatar's
    // world transform so moving the player does not pull cloth through space.
    const m=char.matrixWorld.clone().invert().multiply(B[this.bone].matrixWorld);
    for(const q of this.pts){
      if(q.pin){q.p.copy(q.local).applyMatrix4(m); q.o.copy(q.p); continue;}
      const v=tmp.subVectors(q.p,q.o).multiplyScalar(.95); q.o.copy(q.p); q.p.add(v); q.p.y-=.0027;
      if(q.memory) q.p.lerp(tmp.copy(q.local).applyMatrix4(m),q.memory);
    }
    for(let it=0;it<8;it++){
      for(const [a,b,len,k] of this.links){
        ab.subVectors(b.p,a.p); const d=ab.length()||1e-6;
        const wa=a.pin?0:1, wb=b.pin?0:1; if(!(wa+wb)) continue;
        ab.multiplyScalar(k*(d-len)/d/(wa+wb));
        if(wa) a.p.add(ab); if(wb) b.p.sub(ab);
      }
      if(it%3===2) for(const q of this.pts) if(!q.pin) collide(q.p);
    }
  }
}
class Cloth extends Verlet{
  constructor(cols,rows,shape,material,memory){
    super('hips'); const g=[]; const uv=[],idx=[];
    for(let j=0;j<rows;j++){g[j]=[]; for(let i=0;i<cols;i++){
      g[j][i]=this.point(shape(i/(cols-1),j/(rows-1),i),j===0,memory); uv.push(i/(cols-1)*3,j/(rows-1));
    }}
    for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
      if(i+1<cols)this.link(g[j][i],g[j][i+1]);
      if(j+1<rows)this.link(g[j][i],g[j+1][i]);
      if(j+2<rows)this.link(g[j][i],g[j+2][i],.2);
      if(i+1<cols&&j+1<rows){
        this.link(g[j][i],g[j+1][i+1],.3); this.link(g[j][i+1],g[j+1][i],.3);
        const a=j*cols+i; idx.push(a,a+cols,a+1,a+1,a+cols,a+cols+1);
      }
    }
    this.geo=new THREE.BufferGeometry();
    this.geo.setAttribute('position',new THREE.BufferAttribute(new Float32Array(cols*rows*3),3));
    this.geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2)); this.geo.setIndex(idx);
    this.mesh=new THREE.Mesh(this.geo,material);
    this.mesh.castShadow=this.mesh.receiveShadow=true; this.mesh.frustumCulled=false; scene.add(this.mesh);
  }
  draw(){
    const a=this.geo.attributes.position;
    this.pts.forEach((q,i)=>a.setXYZ(i,q.p.x,q.p.y,q.p.z)); a.needsUpdate=true; this.geo.computeVertexNormals();
  }
}
const coat=new Cloth(37,13,(u,v,i)=>{
  const t=.4+u*(PI*2-.8), r=1+.05*sin(i*1.9)*v;
  return V(sin(t)*(.17+.13*v)*r, 1.03-v*.57-(v===1?.025*abs(sin(i*2.7)):0), cos(t)*(.128+.11*v)*r);
},M.coat,.025);
const sash=new Cloth(5,14,(u,v)=>V(.075+u*.085+v*.02, 1.02-v*.6-(v===1?.04*u:0), .17+v*.03+.012*sin(u*9)),M.sash,.008);
function fray(mesh,depth){
  const alpha=canvasTex((x,y)=>{
    const cut=TEX*depth*(noise(x/TEX,0,14)*.8+noise(x/TEX,0,96)*.5);
    const v=y<cut?0:255; return [v,v,v,255];
  });
  alpha.wrapT=THREE.ClampToEdgeWrapping;
  const m=mesh.material.clone(); m.alphaMap=alpha; m.alphaTest=.5; mesh.material=m;
}
fray(coat.mesh,.07); fray(sash.mesh,.14);
/* ========== UPPER BODY UPGRADE ========== */
{
// remove the old torso, arms and rigid details
char.children.filter(o=>o.isSkinnedMesh&&(o.material===M.coat||o.material===M.shirt)).forEach(o=>char.remove(o));
for(const n of ['hips','spine','chest','foreL','foreR']) B[n].children.filter(o=>!o.isBone).forEach(o=>B[n].remove(o));

// darker, softer materials
M.coat.color.setScalar(.68); M.coat.normalScale.set(.4,.4);
M.leather.color.setScalar(.8); M.leather.normalScale.set(.6,.6);
const vestMat=fabric('#2b2622',{weave:1.2,crease:.4,wear:.7,rough:.9,strength:1.6});
const lapelMat=M.coat.clone(); lapelMat.color.setScalar(.52);
const thread=new THREE.MeshStandardMaterial({color:0x8a7256,roughness:.9});

// every piece is skinned, so it bends with the body instead of floating
function bind(g,m,weight){
  const p=g.attributes.position, si=[], sw=[];
  for(let i=0;i<p.count;i++){
    const [a,b,w]=weight(p.getX(i),p.getY(i));
    si.push(bones.indexOf(B[a]),bones.indexOf(B[b]),0,0); sw.push(1-w,w,0,0);
  }
  g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(si,4));
  g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(sw,4));
  const mesh=new THREE.SkinnedMesh(g,m);
  mesh.castShadow=mesh.receiveShadow=true; mesh.frustumCulled=false;
  char.add(mesh); mesh.bind(skeleton); return mesh;
}
const torsoW=(x,y)=>y<1.17?['hips','spine',ease((y-1.03)/.12)]:['spine','chest',ease((y-1.2)/.16)];
function sample(T,y){
  let i=0; while(i<T.length-2&&y>T[i+1][0]) i++;
  const p=T[max(i-1,0)], a=T[i], b=T[i+1], q=T[min(i+2,T.length-1)], t=clamp((y-a[0])/(b[0]-a[0]),0,1);
  return a.slice(1).map((_,k)=>{const c=k+1;
    return .5*(2*a[c]+(b[c]-p[c])*t+(2*p[c]-5*a[c]+4*b[c]-q[c])*t*t+(3*a[c]-p[c]-3*b[c]+q[c])*t*t*t);});
}

/* ---- torso surface: height, half width, front, back ---- */
const TORSO=[[.94,.150,.110,.108],[1.02,.146,.108,.104],[1.08,.136,.103,.098],[1.16,.138,.108,.100],
  [1.25,.157,.124,.108],[1.35,.180,.136,.118],[1.42,.195,.128,.116],[1.47,.192,.106,.102],
  [1.505,.145,.082,.086],[1.535,.064,.062,.064]];
function body(th,y,off=0){
  const [w,f,bk]=sample(TORSO,y), s=sin(th), c=cos(th);
  const fold=.003*sin(y*150+3*sin(th*3))*exp(-(((y-1.14)/.06)**2))
            +.0015*sin(th*9+y*40)*exp(-(((y-1.28)/.1)**2));
  return [sign(s)*abs(s)**.8*(w+off+fold), y, sign(c)*abs(c)**.8*((c>0?f:bk)+off+fold)];
}
const angleAt=(x,y)=>Math.asin(min(1,(x/sample(TORSO,y)[0])**1.25));
function panel(t0,t1,y0,y1,off,m,cols=40){
  return bind(grid(cols,70,(u,v)=>{const y=lerp(y0,y1,v); return body(lerp(t0(y),t1(y),u),y,off);}),m,torsoW);
}
function line(pts,r,m){
  const curve=new THREE.CatmullRomCurve3(pts.map(p=>V(...p)));
  bind(new THREE.TubeGeometry(curve,max(40,pts.length),r,6),m,torsoW);
}
const open=y=>sample([[.94,.064],[1.1,.052],[1.25,.054],[1.38,.07],[1.47,.068],[1.535,.042]],y)[0];
const vestV=y=>.001+.054*clamp((y-1.22)/.28,0,1);
const shirtV=y=>.001+.036*clamp((y-1.33)/.19,0,1);

// skin, shirt, waistcoat, coat
panel(y=>-.55,y=>.55,1.3,1.525,-.012,M.skin);
for(const k of [-1,1]){
  const side=(inner,outer,y0,y1,off,m)=>panel(
    y=>k>0?angleAt(inner(y),y):-outer, y=>k>0?outer:-angleAt(inner(y),y), y0,y1,off,m);
  side(shirtV,1.1,1.15,1.525,-.008,M.shirt);
  side(vestV,1.3,.97,1.495,-.004,vestMat);
  const edge=(fn,y0,y1,off)=>Array.from({length:40},(_,i)=>{
    const y=lerp(y0,y1,i/39); return body(k*angleAt(fn(y),y),y,off);});
  line(edge(shirtV,1.33,1.52,-.006),.0032,M.shirt);
  line(edge(vestV,1.22,1.495,-.002),.0028,M.leather);
}
panel(y=>angleAt(open(y),y), y=>PI*2-angleAt(open(y),y), .97,1.535,0,M.coat,96);

// lapels, edge piping and stitching
for(const k of [-1,1]){
  const at=(x,y,off)=>body(k*angleAt(x,y),y,off);
  const wide=v=>.012+.04*sin(PI*v**.8)*(v>.82&&v<.88?.55:1);
  bind(grid(8,50,(u,v)=>{
    const y=1.2+v*.315; return at(open(y)+u*wide(v),y,.004+.007*sin(u*PI*.5));
  }),lapelMat,torsoW);
  line(Array.from({length:50},(_,i)=>{const v=i/49,y=1.2+v*.315; return at(open(y)+wide(v),y,.012);}),.0024,M.leather);
  line(Array.from({length:60},(_,i)=>{const y=lerp(.97,1.52,i/59); return at(open(y),y,.002);}),.0034,M.leather);
  line(Array.from({length:60},(_,i)=>{const y=lerp(.97,1.2,i/59); return at(open(y)+.01,y,.0015);}),.0008,thread);
}

// standing collar
bind(grid(72,8,(u,v)=>{
  const th=lerp(.85,PI*2-.85,u), r=.066+v*v*.018;
  return [sin(th)*r, 1.512+v*.042-.012*(1+cos(th)), cos(th)*r];
}),lapelMat,torsoW);

/* ---- buttons and button holes ---- */
function place(g,th,y,off){
  const p=V(...body(th,y,off)), n=V(...body(th,y,off+.01)).sub(p).normalize();
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0,0,1),n));
  return g.translate(p.x,p.y,p.z);
}
const buttons=[];
const button=(th,y,off,r)=>{
  buttons.push(place(new THREE.SphereGeometry(r*.75,16,10).scale(1,1,.55),th,y,off+.002));
  buttons.push(place(new THREE.TorusGeometry(r*.8,r*.22,8,20),th,y,off+.001));
};
for(const k of [-1,1]) for(let i=0;i<5;i++){
  const y=1.39-i*.064, x=open(y)+.04;
  button(k*angleAt(x,y),y,.008,.0095);
  line([x-.028,x-.022,x-.014].map(a=>body(k*angleAt(a,y),y,.004)),.0014,thread);
}
for(let i=0;i<3;i++) button(.075,1.2-i*.035,-.001,.006);

/* ---- flat leather straps that hug the body: path is [angle,height] ---- */
function strap(path,width,m,off,wave=0){
  const R=.15, curve=new THREE.CatmullRomCurve3(path.map(([t,y])=>V(t*R,y,0)));
  const at=(u,v,lift=0)=>{
    const p=curve.getPointAt(u), t=curve.getTangentAt(u), d=(v-.5)*width;
    return body((p.x-t.y*d)/R, p.y+t.x*d, off+lift+.004*sin(v*PI)+wave*sin(u*70+v*11)*sin(v*PI));
  };
  bind(grid(180,8,(u,v)=>at(u,v)),m,torsoW);
  const run=(v,lift)=>Array.from({length:140},(_,i)=>at(i/139,v,lift));
  for(const v of [0,1]) line(run(v,0),.0024,m);
  if(!wave) for(const v of [.14,.86]) line(run(v,.0008),.0007,thread);
}
strap([[1.15,1.11],[.55,1.2],[0,1.31],[-.5,1.41],[-.95,1.485],[-1.6,1.5],[-2.25,1.48],
  [-2.8,1.4],[-3.5,1.28],[-4.6,1.12]],.048,M.leather,.014);
const around=(fn)=>Array.from({length:25},(_,i)=>{const t=-PI+i/24*PI*2; return [t,fn(t)];});
strap(around(t=>1.088),.048,M.leather,.017);
strap(around(t=>1.04+.006*sin(t*2)),.056,M.sash,.017,.0035);
strap(around(t=>.998-.028*sin(t)),.03,M.leather,.023);

/* ---- buckles ---- */
function buckle(th,y,off,w,h,roll){
  const pts=[[-1,-.7],[-1,.7],[-.7,1],[.7,1],[1,.7],[1,-.7],[.7,-1],[-.7,-1]].map(([a,b])=>V(a*w,b*h,0));
  const parts=[
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts,true,'catmullrom',.25),64,.0055,8,true),
    new THREE.CylinderGeometry(.003,.0035,w*1.9,8).rotateZ(PI/2).translate(0,0,.004),
    new THREE.CylinderGeometry(.004,.004,h*1.9,8)
  ];
  for(const g of parts) g.rotateZ(roll);
  bind(place(mergeGeometries(parts),th,y,off),M.metal,torsoW);
}
buckle(-.5,1.41,.025,.026,.033,.75);
buckle(0,1.088,.028,.04,.031,0);
buckle(.75,.978,.032,.018,.018,0);
for(let i=0;i<14;i++) button(-PI+.25+i*.43,1.088,.022,.0045);
bind(mergeGeometries(buttons),M.metal,torsoW);

/* ---- trousers top and sash knot ---- */
const hipW=()=>['hips','hips',0];
bind(grid(48,8,(u,v)=>{const t=u*PI*2; return [sin(t)*lerp(.13,.14,v), .9+v*.1, cos(t)*.098];}),M.pants,hipW);
for(const [r,x,y,rz] of [[.022,.088,1.038,.5],[.017,.105,1.022,-.7]])
  bind(new THREE.TorusKnotGeometry(r,.009,64,8).scale(1.1,.9,.65).rotateZ(rz).translate(x,y,.142),M.sash,hipW);
sash.pts.forEach((q,n)=>{ // pleated, gathered sash
  const i=n%5, j=Math.floor(n/5), u=i/4, v=j/13;
  q.p.set(.092+(u-.5)*lerp(.035,.105,v)+v*.02, 1.028-v*.56-(j===13?.035*u:0), .148+v*.022+(i%2?.011:-.003));
  q.o.copy(q.p); q.local.copy(q.p).sub(W.hips);
});
sash.links.forEach(l=>l[2]=l[0].p.distanceTo(l[1].p));

/* ---- sleeves, turned-back cuffs, lace ---- */
const ARM=[[1.02,.351,.050],[1.09,.335,.049],[1.18,.305,.051],[1.27,.277,.056],[1.36,.245,.064],
  [1.43,.215,.069],[1.475,.19,.06],[1.502,.168,.012]];
for(const [s,k] of [['L',1],['R',-1]]){
  const armW=(x,y)=>y>1.38?['arm'+s,'chest',ease((y-1.41)/.09)]:['fore'+s,'arm'+s,ease((y-1.13)/.1)];
  const foreW=()=>['fore'+s,'fore'+s,0];
  bind(grid(48,90,(u,v)=>{
    const y=lerp(1.02,1.502,v), t=u*PI*2, [x,r]=sample(ARM,y);
    const fold=.0045*sin(y*210+2.5*sin(t))*exp(-(((y-1.18)/.05)**2))
              +.0022*sin(y*120+t*3)*exp(-(((y-1.36)/.05)**2));
    return [k*x+sin(t)*(r+fold), y, cos(t)*(r+fold)];
  }),M.coat,armW);
  const cuff=(t,v,off=0)=>{
    const r=lerp(.084,.066,v)+off+.0025*sin(t*5+v*4);
    return [k*lerp(.357,.333,v)+sin(t)*r, lerp(.978,1.075,v)+.008*v*cos(t), cos(t)*r];
  };
  bind(grid(64,12,(u,v)=>cuff(u*PI*2,v)),M.coat,foreW);
  for(const [v,r,m] of [[0,.0045,M.leather],[1,.0045,M.leather],[.13,.0009,thread],[.87,.0009,thread]]){
    const curve=new THREE.CatmullRomCurve3(Array.from({length:40},(_,i)=>V(...cuff(i/40*PI*2,v,.001))),true);
    bind(new THREE.TubeGeometry(curve,80,r,6,true),m,foreW);
  }
  for(let i=0;i<3;i++){
    const p=cuff(k*(.15+i*.42),.55,.003);
    bind(new THREE.SphereGeometry(.0085,14,10).translate(...p),M.metal,foreW);
  }
  bind(grid(72,10,(u,v)=>{
    const t=u*PI*2, r=lerp(.05,.03,v)*(1+.14*sin(t*15)*(1-v));
    return [k*lerp(.367,.35,v)+sin(t)*r, lerp(.937,1.005,v)+.006*sin(t*9)*(1-v), cos(t)*r];
  }),M.shirt,foreW);
}

/* ---- flintlock pistol ---- */
const wood=new THREE.MeshPhysicalMaterial({color:0x3b1c0d,roughness:.4,clearcoat:.6});
const iron=new THREE.MeshStandardMaterial({color:0x4a4744,metalness:.9,roughness:.35});
const gun=new THREE.Group(); gun.position.set(-.01,1.092,.142).sub(W.hips); gun.rotation.z=-.22; B.hips.add(gun);
const part=(g,m,x=0,y=0,z=0)=>{const o=new THREE.Mesh(g,m); o.position.set(x,y,z); o.castShadow=true; gun.add(o); return o;};
const stock=new THREE.Shape();
stock.moveTo(-.12,.004); stock.lineTo(.02,.012); stock.quadraticCurveTo(.065,.006,.095,-.045);
stock.quadraticCurveTo(.1,-.07,.075,-.068); stock.quadraticCurveTo(.045,-.02,0,-.016); stock.lineTo(-.12,-.008);
part(new THREE.ExtrudeGeometry(stock,{depth:.012,bevelSize:.004,bevelThickness:.004}),wood,0,0,-.006);
part(Cyl(.0085,.01,.17,8).rotateZ(PI/2),iron,-.07,.015);
for(const x of [-.152,-.09,-.03]) part(Tor(.0105,.0025).rotateY(PI/2),M.metal,x,.014);
part(Box(.05,.017,.004),M.metal,.002,.002,.012);
part(Tor(.01,.003),iron,.012,.022,.012);
part(new THREE.TorusGeometry(.017,.0025,8,24,PI),M.metal,.018,-.016).rotation.z=PI;
part(S(.012),M.metal,.086,-.062);

/* ---- cutlass in scabbard ---- */
add('hips',new THREE.TorusGeometry(.038,.005,8,24,PI*1.4),M.metal,[-.183,1.01,.005],[0,PI/2,-.6]);
tube('hips',[[-.17,1.0,.01],[-.16,1.06,.035],[-.155,1.12,.055]],.014,M.leather);
add('hips',S(.019),M.metal,[-.154,1.128,.058]);
tube('hips',[[-.185,.99,-.01],[-.24,.76,-.07],[-.285,.49,-.14]],.019,M.leather);
for(const [x,y,z] of [[-.19,.97,-.016],[-.282,.505,-.136]]) add('hips',S(.023),M.metal,[x,y,z],[0,0,-.25],[1,1.4,1]);
}
/* ---------- Dreadlocks ---------- */
const hair=new Verlet('head'), strands=[];
for(let i=0;i<64;i++){
  const t=1.08+(i/63)*(PI*2-2.16), layer=i%2, r=.09+layer*.014, chain=[];
  for(let j=0;j<8;j++){
    const d=r+min(j,3)*.012;
    chain.push(hair.point(V(sin(t)*d,1.718-layer*.02-j*(.042+(i%5)*.002),cos(t)*d-.014),j<2,j<4?.03:.004));
    if(j) hair.link(chain[j-1],chain[j]);
    if(j>1) hair.link(chain[j-2],chain[j],.15);
  }
  strands.push(chain);
}
const COPIES=3, SEG=28, SIDES=6, total=strands.length*COPIES;
const hairPos=new Float32Array(total*(SEG+1)*(SIDES+1)*3), hairIdx=[];
for(let l=0;l<total;l++)for(let j=0;j<SEG;j++)for(let i=0;i<SIDES;i++){
  const a=l*(SEG+1)*(SIDES+1)+j*(SIDES+1)+i, b=a+SIDES+1; hairIdx.push(a,a+1,b,b,a+1,b+1);
}
const hairGeo=new THREE.BufferGeometry();
hairGeo.setAttribute('position',new THREE.BufferAttribute(hairPos,3)); hairGeo.setIndex(hairIdx);
const dreads=new THREE.Mesh(hairGeo,new THREE.MeshPhysicalMaterial({color:0x1b100a,roughness:.62,sheen:.6,sheenColor:0x6a4028}));
dreads.castShadow=dreads.receiveShadow=true;
const beads=new THREE.InstancedMesh(S(.01),M.metal,22);
dreads.frustumCulled=beads.frustumCulled=false; scene.add(dreads,beads);
const dummy=new THREE.Object3D();
const curves=strands.map(c=>new THREE.CatmullRomCurve3(c.map(q=>q.p)));
const hp=V(), tan=V(), sx=V(), sy=V();
function drawHair(){
  let n=0, b=0;
  curves.forEach((curve,s)=>{
    for(let c=0;c<COPIES;c++){
      const seed=s*7+c*13, length=c?.55+hash(seed,4)*.45:1;
      for(let j=0;j<=SEG;j++){
        const u=j/SEG, t=u*length;
        curve.getPoint(t,hp); curve.getTangent(t,tan);
        sx.set(tan.z,0,-tan.x); if(sx.lengthSq()<1e-4) sx.set(1,0,0); sx.normalize(); sy.crossVectors(tan,sx).normalize();
        const spread=min(1,u*4)*(c?.012:.003);
        hp.addScaledVector(sx,sin(u*13+seed)*spread).addScaledVector(sy,cos(u*11+seed*2)*spread*.7);
        const r=(c?.0036:.0068)*(1+.22*sin(u*75+seed))*(1-.7*u**3);
        for(let i=0;i<=SIDES;i++){
          const a=i/SIDES*PI*2, ca=cos(a)*r, sa=sin(a)*r;
          hairPos[n++]=hp.x+sx.x*ca+sy.x*sa; hairPos[n++]=hp.y+sx.y*ca+sy.y*sa; hairPos[n++]=hp.z+sx.z*ca+sy.z*sa;
        }
      }
    }
    if(s%3===0){
      curve.getPoint(.45+hash(s,9)*.45,dummy.position);
      dummy.scale.set(.9,1.4,.9); dummy.updateMatrix(); beads.setMatrixAt(b++,dummy.matrix);
    }
  });
  hairGeo.attributes.position.needsUpdate=true; hairGeo.computeVertexNormals();
  beads.instanceMatrix.needsUpdate=true;
}

/* ---------- Animations ---------- */
/* ---------- Animations ---------- */
const TAU=PI*2;
const qe=(x=0,y=0,z=0,o='XYZ')=>new THREE.Quaternion().setFromEuler(new THREE.Euler(x,y,z,o));

// smooth keyframe curve: kf(time, [[time,value],...])
function kf(t,k){
  if(t<=k[0][0]) return k[0][1];
  let i=0; while(i<k.length-2&&t>k[i+1][0]) i++;
  const slope=n=>{
    if(n<=0||n>=k.length-1) return 0;
    const a=(k[n][1]-k[n-1][1])/(k[n][0]-k[n-1][0]), b=(k[n+1][1]-k[n][1])/(k[n+1][0]-k[n][0]);
    return a*b<=0?0:2*a*b/(a+b);
  };
  const h=k[i+1][0]-k[i][0], u=clamp((t-k[i][0])/h,0,1), u2=u*u, u3=u2*u;
  return (2*u3-3*u2+1)*k[i][1]+(u3-2*u2+u)*h*slope(i)+(-2*u3+3*u2)*k[i+1][1]+(u3-u2)*h*slope(i+1);
}

// ankle position while the foot rolls on its heel (pitch<0) or ball (pitch>0)
function footRoll(z,p){
  const pivot=p>0?.12:-.07;
  return {y:.09*cos(p)+pivot*sin(p), z:z+pivot+.09*sin(p)-pivot*cos(p)};
}
function footCycle(ph,g){
  const front=(g.cz||0)+g.S/2, back=front-g.S;
  if(ph<g.duty){
    const u=ph/g.duty, pitch=kf(u,[[0,g.strike],[.18,0],[.55,0],[1,g.off]]);
    return {...footRoll(front-g.S*u,pitch),pitch};
  }
  const s=(ph-g.duty)/(1-g.duty), a=footRoll(back,g.off), b=footRoll(front,g.strike);
  const m=-g.S*(1-g.duty)/g.duty*g.retract, s2=s*s, s3=s2*s;
  const z=(2*s3-3*s2+1)*a.z+(s3-2*s2+s)*m+(-2*s3+3*s2)*b.z+(s3-s2)*m;
  const pitch=kf(s,[[0,g.off],[.3,g.off*g.tuck],[.72,0],[1,g.strike]]);
  const y=lerp(a.y,b.y,ease(s))+g.lift*max(0,sin(PI*s**.75))**1.5;
  return {y:max(y,footRoll(0,pitch).y),z,pitch};
}
function locomote(t,g){
  const ph=t%1, c=cos(TAU*ph), m=cos(TAU*(ph-g.duty/2)), b=cos(2*TAU*(ph-g.duty/2)), a=cos(TAU*(ph-.04));
  const l=footCycle(ph,g), r=footCycle((ph+.5)%1,g);
  return {
    hips:[g.sway*m, g.h+g.bob*b, 0],
    pelvis:[g.lean*.4, -g.twist*c, g.list*m],
    L:{p:[.095,l.y,l.z],pitch:l.pitch,yaw:.07},
    R:{p:[-.095,r.y,r.z],pitch:r.pitch,yaw:-.07},
    rot:{
      spine:[g.lean*.4, g.twist*c, -g.list*m*.7], chest:[g.lean*.2+.02*b, g.twist*c*.9, 0],
      neck:[-g.lean*.4, -g.twist*c*.5, 0], head:[-g.lean*.5, -g.twist*c*.4, -g.list*m*.3],
      armL:[g.armOff+g.arm*a,0,-g.inward], armR:[g.armOff-g.arm*a,0,g.inward],
      foreL:[-g.elbow-g.flex*(.5-.5*a),0,0], foreR:[-g.elbow-g.flex*(.5+.5*a),0,0],
      handL:[-.08*a,0,0], handR:[.08*a,0,0]
    }
  };
}
const WALK={S:.70,duty:.62,lift:.07,strike:-.38,off:.75,tuck:.6,retract:.5,h:.955,bob:.018,sway:.028,
  twist:.09,list:.05,lean:.06,arm:.32,armOff:.02,elbow:.15,flex:.3,inward:.16};
const RUN={...WALK,S:.76,duty:.37,lift:.26,strike:-.08,off:.9,tuck:1.3,retract:.35,h:.93,bob:-.035,sway:.012,
  twist:.16,list:.04,lean:.24,arm:.75,armOff:.1,elbow:1.35,flex:.35,inward:.12,cz:-.03};
const SPRINT={...RUN,S:.8,duty:.28,lift:.36,off:1.05,tuck:1.35,h:.91,bob:-.04,lean:.42,arm:1.15,elbow:1.4,flex:.4,cz:-.06};
const SNEAK={...WALK,S:.5,duty:.68,lift:.12,strike:.25,off:.5,h:.76,bob:.015,sway:.045,lean:.5,
  arm:.15,armOff:-.3,elbow:.8,flex:.2,inward:-.05};
const BACK={...WALK,S:.45,lift:.06,strike:-.15,off:.45,lean:.02,arm:.16};
const SWAGGER={...WALK,S:.55,sway:.065,list:.11,twist:.18,lean:-.05,arm:.14,elbow:.7,flex:.4,inward:-.18};

// relaxed standing pose with breathing and weight shift
function stand(t,shift=1){
  const br=sin(TAU*t*2), w=sin(TAU*t)*shift;
  return {
    hips:[.035*w, .95+.003*br, 0], pelvis:[0,.04*w,.045*w],
    L:{p:[.125,.09,.035],pitch:0,yaw:.2}, R:{p:[-.125,.09,-.03],pitch:0,yaw:-.2},
    rot:{spine:[.02,-.02*w,-.035*w], chest:[-.012*br,0,-.015*w], neck:[0,.04*sin(TAU*t+1),0],
      head:[.02+.008*br,.14*sin(TAU*t+.6),.015*w],
      armL:[.02+.012*br,0,-.17-.012*br], armR:[.02+.012*br,0,.17+.012*br],
      foreL:[-.2,0,0], foreR:[-.2,0,0]}
  };
}

// name: [duration, loop, pose(t in 0..1), ground speed]
const CLIPS={};
const move=(name,dur,g,dir=1)=>CLIPS[name]=[dur,true,t=>locomote(dir>0?t:1-t,g),dir*g.S/(g.duty*dur)];
CLIPS.Idle=[6,true,t=>stand(t)];
move('Walk',1.15,WALK); move('Walk Back',1.3,BACK,-1); move('Run',.72,RUN);
move('Sprint',.58,SPRINT); move('Sneak',1.7,SNEAK); move('Swagger',1.4,SWAGGER);
CLIPS.Swagger[2]=t=>{
  const q=locomote(t,SWAGGER), s=sin(TAU*t);
  q.rot.head=[-.03,.15*s,.14*s];
  q.rot.foreL=[-.8,.25*sin(TAU*t*2),.1*s]; q.rot.foreR=[-.8,.25*cos(TAU*t*2),.1*s];
  return q;
};
CLIPS.Crouch=[4,true,t=>{
  const q=stand(t,.5);
  q.hips=[q.hips[0],.6+.004*sin(TAU*t*2),-.08]; q.pelvis=[.25,0,0];
  q.L={p:[.15,.09,.12],pitch:0,yaw:.3}; q.R={p:[-.15,.15,-.14],pitch:.8,yaw:-.3};
  Object.assign(q.rot,{spine:[.2,0,0],chest:[.12,0,0],head:[-.4,.5*sin(TAU*t),0],
    armL:[-.45,0,-.05],armR:[-.35,0,.05],foreL:[-.9,0,0],foreR:[-.8,0,0]});
  return q;
}];
CLIPS.Jump=[1.6,true,t=>{
  const u=clamp((t-.3)/.36,0,1), air=t>.3&&t<.66, h=air?4*u*(1-u)*.38:0;
  const hipY=air?1.02+h:kf(t,[[0,.95],[.18,.7],[.3,1.02],[.66,1.02],[.76,.7],[1,.95]]);
  const pitch=kf(t,[[0,0],[.2,0],[.3,.8],[.46,.45],[.62,.4],[.68,0],[1,0]]);
  const foot=k=>{const tuck=air?sin(PI*u)*(k>0?.2:.12):0;
    return {p:[.12*k, footRoll(0,pitch).y+h+tuck, (k>0?.05:-.04)+tuck*.3*k], pitch, yaw:.15*k};};
  const lean=kf(t,[[0,0],[.18,.45],[.32,.05],[.5,.08],[.66,.1],[.76,.4],[1,0]]);
  const swing=kf(t,[[0,0],[.2,.8],[.36,-1.7],[.52,-1.3],[.68,-.35],[.78,-.6],[1,0]]);
  const bend=kf(t,[[0,-.2],[.2,-.4],[.36,-.7],[.6,-.5],[.78,-.8],[1,-.2]]);
  return {hips:[0,hipY,-.12*lean],pelvis:[lean*.4,0,0],L:foot(1),R:foot(-1),
    rot:{spine:[lean*.4,0,0],chest:[lean*.2,0,0],head:[-lean*.6,0,0],
      armL:[swing,0,-.05],armR:[swing,0,.05],foreL:[bend,0,0],foreR:[bend,0,0]}};
}];
CLIPS['Sword Slash']=[1.8,true,t=>{
  const k=v=>kf(t,v);
  const twist=k([[0,0],[.3,-.55],[.4,-.6],[.52,.5],[.66,.6],[1,0]]);
  const lunge=k([[0,0],[.3,-.06],[.52,.14],[.68,.13],[1,0]]);
  return {hips:[0,k([[0,.9],[.34,.91],[.52,.82],[.7,.85],[1,.9]]),lunge],pelvis:[0,twist*.5,0],
    L:{p:[.14,.09,.24],pitch:0,yaw:.15}, R:{p:[-.15,.09,-.22],pitch:0,yaw:-.55},
    rot:{spine:[.08+lunge*.8,twist*.45,0],chest:[lunge*.6,twist*.4,0],head:[0,-twist*.9,0],
      armR:[k([[0,-.3],[.3,-2.5],[.4,-2.65],[.52,-.9],[.66,-.35],[1,-.3]]),0,
            k([[0,.1],[.3,-.6],[.4,-.65],[.52,.35],[.66,.6],[1,.1]])],
      foreR:[k([[0,-.9],[.3,-1.5],[.4,-1.4],[.52,-.15],[.66,-.3],[1,-.9]]),0,0],
      armL:[k([[0,-.2],[.35,-.8],[.55,.5],[1,-.2]]),0,.35],foreL:[-.8,0,0]}};
}];
CLIPS['Pistol Aim']=[3,true,t=>{
  const raise=kf(t,[[0,0],[.22,1],[.78,1],[1,0]]), kick=kf(t,[[0,0],[.5,0],[.53,1],[.68,0],[1,0]]);
  const yaw=.65*raise;
  return {hips:[0,.93,-.02*kick],pelvis:[0,yaw,0],
    L:{p:[.11,.09,-.17],pitch:0,yaw:1}, R:{p:[-.11,.09,.17],pitch:0,yaw:.15},
    rot:{spine:[-.05*kick,.15*raise,0],chest:[-.09*kick,.05,0],head:[0,-(yaw+.15*raise),.07*raise],
      armL:[.1,0,-.05],foreL:[-.45,0,0],armR:[0,0,.17],foreR:[-.3,0,0]},
    aim:{dir:[0,.02+.4*kick,1],w:raise}};
}];
CLIPS.Wave=[3,true,t=>{
  const q=stand(t,.6), w=kf(t,[[0,0],[.22,1],[.8,1],[1,0]]), s=sin(TAU*t*6)*w;
  q.rot.armR=[-.45*w,0,lerp(.17,-1.55,w)-.08*s];
  q.rot.foreR=[lerp(-.2,-.25,w),0,-1.35*w+.4*s];
  q.rot.handR=[0,0,.3*s]; q.rot.head=[0,-.1*w,.09*w];
  return q;
}];
CLIPS.Bow=[3.4,true,t=>{
  const a=kf(t,[[0,0],[.36,1],[.62,1],[.95,0],[1,0]]), flourish=sin(PI*a);
  return {hips:[0,.95-.08*a,-.13*a],pelvis:[.3*a,0,0],
    L:{p:[.11,.09,.03+.22*a],pitch:-.35*a,yaw:.2}, R:{p:[-.12,.09,-.03-.08*a],pitch:0,yaw:-.2-.3*a},
    rot:{spine:[.45*a,0,0],chest:[.3*a,0,0],neck:[-.1*a,0,0],head:[-.2*a,0,0],
      armR:[-.7*a,0,.17-1.1*a-.4*flourish],foreR:[-.2-.4*flourish,0,0],
      armL:[.9*a,0,-.17+.5*a],foreL:[-.2,0,0]}};
}];
CLIPS.Dance=[2,true,t=>{
  const beat=abs(sin(TAU*t*2)), side=sin(TAU*t);
  const foot=k=>{const up=max(0,side*k)**1.5*abs(sin(TAU*t*2));
    return {p:[k*(.13+.05*up),.09+.22*up,.14*up],pitch:.6*up,yaw:.35*k};};
  return {hips:[-.07*side,.86+.07*beat,0],pelvis:[0,.3*side,-.1*side],L:foot(1),R:foot(-1),
    rot:{spine:[0,-.2*side,.12*side],chest:[0,-.2*side,.05*side],head:[.08*beat,.15*side,-.12*side],
      armL:[-.4,0,.6+.4*side],armR:[-.4,0,-.6+.4*side],
      foreL:[-1.1-.3*beat,0,.3*side],foreR:[-1.1-.3*beat,0,.3*side]}};
}];
CLIPS.Death=[2.6,false,t=>{
  const k=v=>kf(t,v), fall=k([[0,0],[.3,.05],[.75,1],[1,1]]);
  const foot=s=>({p:[s*lerp(.12,s>0?.2:.16,fall), .09, lerp(s>0?.04:-.04,s>0?.38:.3,fall)],
    pitch:-1.25*fall, yaw:s*(.2+.4*fall)});
  return {hips:[.04*fall, k([[0,.95],[.1,.93],[.3,.82],[.55,.55],[.73,.14],[.8,.19],[.9,.15],[1,.15]]),
      k([[0,0],[.1,-.07],[.3,-.12],[.73,-.46],[1,-.46]])],
    pelvis:[k([[0,0],[.1,-.15],[.32,.1],[.73,-1.53],[1,-1.53]]),0,.08*fall], L:foot(1), R:foot(-1),
    rot:{spine:[k([[0,0],[.1,-.25],[.35,.3],[.75,-.03],[1,0]]),0,0],
      chest:[k([[0,0],[.1,-.2],[.35,.2],[.75,0],[1,0]]),0,0],
      head:[k([[0,0],[.1,-.45],[.35,.35],[.66,.4],[.78,-.25],[.86,0],[1,0]]),.55*fall,0],
      armL:[k([[0,0],[.2,-.9],[.55,-.7],[.8,0],[1,0]]),0,k([[0,-.17],[.55,.3],[.8,.85],[1,.8]])],
      armR:[k([[0,0],[.2,-.6],[.55,-1],[.8,0],[1,0]]),0,k([[0,.17],[.55,-.4],[.8,-1.1],[1,-1.05]])],
      foreL:[k([[0,-.2],[.2,-1.2],[.8,-.3],[1,-.3]]),0,0],foreR:[k([[0,-.2],[.2,-1.4],[.8,-.5],[1,-.5]]),0,0]}};
}];

/* ---- leg and arm solver ---- */
const rest=(a,b)=>W[b].clone().sub(W[a]).normalize();
const L1=W.legL.distanceTo(W.shinL), L2=W.shinL.distanceTo(W.footL);
function basisQ(dir,hinge){
  const y=dir.clone().negate().normalize(), x=hinge.clone().addScaledVector(y,-hinge.dot(y)).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x,y,x.clone().cross(y)));
}
function solve(pose){
  const out={}, pq=qe(...pose.pelvis,'YXZ');
  for(const [n,r] of Object.entries(pose.rot)) out[n]=qe(...r);
  const hip=V(...pose.hips);
  const offset=s=>W['leg'+s].clone().sub(W.hips).applyQuaternion(pq);
  for(const s of ['L','R']){ // lower the pelvis if a foot is out of reach
    const o=offset(s), [x,y,z]=pose[s].p;
    const reach=y-o.y+Math.sqrt(max(.04,(L1+L2-.003)**2-(x-hip.x-o.x)**2-(z-hip.z-o.z)**2));
    hip.y=-Math.log(exp(-150*hip.y)+exp(-150*reach))/150;
  }
  for(const s of ['L','R']){
    const f=pose[s], d=V(...f.p).sub(hip.clone().add(offset(s)));
    const len=clamp(d.length(),.25,L1+L2-.0005); d.normalize();
    const pole=V(0,0,1).applyQuaternion(pq).applyAxisAngle(V(0,1,0),f.yaw*.5);
    pole.addScaledVector(d,-pole.dot(d)).normalize();
    const cosA=clamp((L1*L1+len*len-L2*L2)/(2*L1*len),-1,1);
    const thigh=d.clone().multiplyScalar(cosA).addScaledVector(pole,Math.sqrt(1-cosA*cosA));
    const shin=d.clone().multiplyScalar(len).addScaledVector(thigh,-L1).normalize();
    const hinge=pole.clone().cross(d).normalize(), X=V(1,0,0);
    const qT=basisQ(thigh,hinge).multiply(basisQ(rest('leg'+s,'shin'+s),X).invert());
    const qS=basisQ(shin,hinge).multiply(basisQ(rest('shin'+s,'foot'+s),X).invert());
    out['leg'+s]=pq.clone().invert().multiply(qT);
    out['shin'+s]=qT.clone().invert().multiply(qS);
    out['foot'+s]=qS.clone().invert().multiply(qe(f.pitch,f.yaw,0,'YXZ'));
  }
  if(pose.aim){
    const chestQ=pq.clone().multiply(out.spine).multiply(out.chest);
    const armDir=rest('armR','foreR');
    const target=new THREE.Quaternion().setFromUnitVectors(armDir,V(...pose.aim.dir).normalize());
    out.armR.slerp(chestQ.invert().multiply(target),pose.aim.w);
    out.foreR.slerp(new THREE.Quaternion().setFromUnitVectors(rest('foreR','handR'),armDir),pose.aim.w);
  }
  out.hips=pq;
  return {hip,out};
}
function bake(name,[dur,,fn]){
  const N=90, times=[], hipPos=[], q=bones.map(()=>[]), none=new THREE.Quaternion();
  for(let i=0;i<=N;i++){
    const {hip,out}=solve(fn(i/N)); times.push(i/N*dur); hipPos.push(hip.x,hip.y,hip.z);
    bones.forEach((b,k)=>q[k].push(...(out[b.name]||none).toArray()));
  }
  return new THREE.AnimationClip(name,dur,[
    new THREE.VectorKeyframeTrack('hips.position',times,hipPos),
    ...bones.map((b,k)=>new THREE.QuaternionKeyframeTrack(b.name+'.quaternion',times,q[k]))]);
}

/* ---- hand-held weapons ---- */
const heldSword=new THREE.Group(), heldGun=new THREE.Group();
for(const g of [heldSword,heldGun]){g.position.set(-.378,.868,0).sub(W.handR); g.visible=false; B.handR.add(g);}
{
  const put=(g,geo,m)=>{const o=new THREE.Mesh(geo,m); o.castShadow=true; g.add(o);};
  const blade=new THREE.Shape();
  blade.moveTo(.05,-.018); blade.quadraticCurveTo(.4,-.035,.68,.035);
  blade.quadraticCurveTo(.42,.012,.05,.016);
  put(heldSword,new THREE.ExtrudeGeometry(blade,{depth:.004,bevelSize:.002,bevelThickness:.002}).rotateY(-PI/2),
    new THREE.MeshStandardMaterial({color:0xb8bcc2,metalness:1,roughness:.28}));
  put(heldSword,Cyl(.012,.012,.11).rotateX(PI/2).translate(0,0,-.005),M.leather);
  put(heldSword,Box(.022,.09,.012).translate(0,0,.052),M.metal);
  put(heldSword,S(.017).translate(0,0,-.065),M.metal);
  const aimQ=new THREE.Quaternion().setFromUnitVectors(V(0,-1,0),rest('armR','foreR'));
  heldGun.quaternion.copy(aimQ);
  put(heldGun,Cyl(.009,.011,.2).translate(0,-.1,.022),M.metal);
  put(heldGun,Box(.022,.13,.022).translate(0,-.055,.006),M.leather);
  put(heldGun,Box(.022,.04,.085).translate(0,0,-.012),M.leather);
}

  return {
    char, bones, B, W, skeleton, M, CLIPS, coat, sash, hair, dreads, beads,
    heldSword, heldGun, colliders, bake, drawHair,
  };
}
