// SPDX-License-Identifier: AGPL-3.0-or-later
// Hand-built cutout sprays. A midrib splits each leaf into two sun angles.
import sharp from 'sharp';
let seed=23900017;
const r=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
const n=Math.round, cos=Math.cos,sin=Math.sin;
const col=(c,a)=>'#'+c.map(x=>n(Math.min(255,x*a)).toString(16).padStart(2,'0')).join('');
let out=[];
for(let i=0;i<3;i++){
  let paths='',blades=[];
  function twig(x,y,t,length,d){
    let f=x+cos(t)*length,g=y+sin(t)*length;
    paths+='<path d="M'+n(x)+' '+n(y)+'L'+n(f)+' '+n(g)+'" stroke="#5a5131" stroke-width="'+(1+d*d*.48)+'"/>';
    if(d>0){
      for(let j=-1;j<=1;j++){
        let q=j==0?1:.54+r()*.43;
        twig(x*(1-q)+f*q,y*(1-q)+g*q,t+j*(.38+r()*.85)+(r()-.5)*.53,length*(.53+r()*.29),d-1);
      }
    }
    if(d<=1){
      for(let j=0;j<11;j++){
        let p=.25+r()*.9;
        let angle=t+(j%2?1:-1)*(.18+r()*1.3)+.33;
        let a=x*(1-p)+f*p,b=y*(1-p)+g*p;
        let len=22+r()*39, h=len*(i===2?.155:.232)*(.5+r());
        let c=cos(angle)*len,e=sin(angle)*len;
        const pos=(along,side)=>n(a+c*along+sin(angle)*h*side)+' '+n(b+e*along-cos(angle)*h*side);
        let tint=[[87,119,42],[104,131,55],[133,150,56],[76,114,48],[61,92,39],[128,156,63],[109,133,47]][n(r()*6)];
        let v=(.57+r()*.75)*(1.16-b*.0004);
        if(r()<.028)tint=[179,136,43];
        blades.push('<path fill="'+col(tint,v)+'" d="M'+pos(0,0)+'Q'+pos(.45,1.7)+' '+pos(1,0)+'Z"/><path fill="'+col(tint,v*(.59+r()*.27))+'" d="M'+pos(0,0)+'Q'+pos(.64,-1.56)+' '+pos(1,0)+'Z"/>');
      }
    }
  }
  for(let k=-1;k<=1;k++)twig(512,1002,-1.57+k*.71,181+r()*23,4);
  for(let k of [-1,1])twig(512,901,-1.57+k*.33,178+r()*28,4);
  paths+=blades.join('');
  out.push(await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">'+paths+'</svg>')).png().toBuffer());
}
let buf=Buffer.alloc(1024*1024*3);
const noise=Array.from({length:1024*1024},()=>r()-.5);
for(let j=0;j<1024;j++)for(let k=0;k<1024;k++){
 let e=k+8*sin(j*.016+k*.029)+3*cos(j*.07+k*.023)+1.8*sin(j*.12+k*.38);
 let v=1+noise[j*1024+n(e)&1048575]*.34;
 for(let l of [3,8,19,59,128]){
    let id=(n(e/l)+137*n(j/(l*5)))&1048575;
    v+=noise[id]*(l===3?.53:.31);
 }
 let off=3*(j*1024+k);
 [113,103,87].forEach((b,i)=>buf[off+i]=Math.max(29,Math.min(215,n(b*v))));
}
out.push(await sharp(buf,{raw:{width:1024,height:1024,channels:3}}).blur(.65).png().toBuffer());
await sharp({create:{width:2048,height:2048,channels:4,background:'#00000000'}})
 .composite(out.map((input,i)=>({input,left:i%2*1024,top:Math.floor(i/2)*1024}))).webp({quality:90,alphaQuality:80}).toFile('assets/botany.webp');
await sharp('assets/botany.webp').resize(512).flatten({background:'#c3d1e0'}).png().toFile('qa/leaves.png');
