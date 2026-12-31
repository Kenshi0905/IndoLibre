// SPDX-License-Identifier: AGPL-3.0-or-later
// One sRGB page shared by all buildings across CDA.
// Source images are local IndoLibre material maps. No street photography.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {catalogue} from './places.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const assets=path.join(root,'assets'), qa=path.join(root,'qa');
const plan=JSON.parse(fs.readFileSync(path.join(root,'../src/lib/world/cda-plan.json'),'utf8'));
const size=4096, cell=512, signHeight=88, signWidth=340;
const rgb=Buffer.alloc(size*size*3,230), uv={};
const stock=['B44B37','A77B55','EDB237','245555','B62C28','558551','DD6D24','A89B6B','4D5F8F','D5A169','F5D8A8','903827','834176','5397AC'];
const inks=['862628','1A3562','104D40','56253C','9A231C','26313B','AA5228','336372','43214F','24417C','B93528','182522'];
const trades=[
  ['Mobile','Digital','ମୋବାଇଲ','PHONES   •   REPAIRS'],
  ['Optics','Eye Studio','ଚଷମା','EYE TEST   /   LENSES'],
  ['Puja','Flowers','ଫୁଲ','FLOWERS   •   INCENSE'],
  ['Tiffin','Kitchen','ଜଳଖିଆ','BARA   •   GHUGUNI   •   CHA'],
  ['Sweets','Bakery','ମିଠା','CHHENA   •   PITHA   •   GAJA'],
  ['Looms','Decor','ବସ୍ତ୍ର','COTTON   •   HANDLOOM'],
  ['Books','Stationery','ବହି','BOOKS   /   GIFTS   /   PRINTS'],
  ['Tailors','Boutique','ଦରଜୀ','DESIGN   •   STITCHING'],
  ['Silver','Jewels','ରୂପା','TARAKASI   •   FILIGREE'],
  ['Stores','Fresh Mart','ଭଣ୍ଡାର','GROCERY   •   STAPLES'],
  ['Electricals','Hardware','ଯନ୍ତ୍ରପାତି','TOOLS   •   FITTINGS'],
  ['Footwear','Shoes','ଜୋତା','SHOES   /   SANDALS']
];
sharp.cache(false);
sharp.concurrency(2);
let seed=42, markup='';
const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const pick=a=>a[Math.floor(rnd()*a.length)];
const clamp=x=>x<0?0:x>255?255:Math.round(x);
const col=c=>c.startsWith('@')?'url(#'+c.slice(1)+')':'#'+c;
function rect(x,y,w,h,c,opacity=1,r=0){
  markup+='<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+r+'" opacity="'+opacity+'" fill="'+col(c)+'"/>';
}
function ring(x,y,r,c,w=0,opacity=1) {
  markup+='<circle cx="'+x+'" cy="'+y+'" r="'+r+'" opacity="'+opacity+'" fill="'+(w?'none':col(c))+'" stroke="'+col(c)+'" stroke-width="'+w+'"/>';
}
function shape(d,c,w=0,opacity=1){
  markup+='<path d="'+d+'" opacity="'+opacity+'" fill="'+(w?'none':col(c))+'" stroke="'+col(c)+'" stroke-width="'+w+'" stroke-linejoin="round"/>';
}
function text(x,y,label,px,c,font='Arial',weight=700) {
  label=String(label).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  markup+='<text x="'+x+'" y="'+y+'" fill="'+col(c)+'" font-family="'+font+'" font-size="'+px+'" font-weight="'+weight+'" text-anchor="middle">'+label+'</text>';
}
function gradient(id,colors,horizontal=false) {
  markup+='<defs><linearGradient id="'+id+'" x1="0" y1="0" x2="'+(+horizontal)+'" y2="'+(+!horizontal)+'">';
  colors.forEach((c,i)=>{markup+='<stop offset="'+i/(colors.length-1)+'" stop-color="#'+c+'"/>';});
  markup+='</linearGradient></defs>';
}
function fill(colors,horizontal=false) {
  gradient('wash',colors,horizontal);
  rect(0,0,cell,cell,'@wash');
}
function bolts(x,y){
  ring(x+1,y+1,2.6,'27211D',0,.58);
  ring(x,y,2.5,'DEDFD9');
  shape('M'+(x-1)+' '+(y+1)+'l2 -2','41362C',1.4);
}

// A few correlated scales give the paint and metal natural wear when viewed
// from the car. Noise is deterministic, including on repeat atlas builds.
function patch(dx,dy){
  const w=2+Math.ceil(cell/dx);
  const f=Float32Array.from({length:w*(2+Math.ceil(cell/dy))},()=>rnd()*2-1);
  return (x,y)=>{
    const i=x/dx,j=y/dy,a=Math.floor(i),b=Math.floor(j),t=i-a,u=j-b,k=b*w+a;
    return (f[k]*(1-t)+f[k+1]*t)*(1-u)+(f[k+w]*(1-t)+f[k+1+w]*t)*u;
  };
}
function paintSign({slot,k,name,entries,local=trades[k][2],tag=trades[k][3],verified}){
  const [, , , , , , s]=entries[0];

  const ink=inks[(s>>>7)%inks.length],paper=pick(['FFF1CF','FDF5DC','F5EBDD','F5F8EB']);
  const pale=s%4===0;
  const body=pale?paper:ink,fg=pale?ink:paper;
  const key=pale?pick(['692D29','702717','7E421E']):pick(['FED363','FFE2A0','FFEFB7','D2E8C7','FFE38D']);
  const style=(slot+Math.floor(s/13))%7;
  const title=s%2&&!verified?name.toUpperCase():name;
  const font=pick(['Arial','Georgia','Trebuchet MS','Arial','Georgia']);
    // Keep long business names legible without truncating the source label.
  const words=title.split(' ');
  let lines=[title];
  if(title.length>19&&words.length>1){
    const candidates=words.slice(1).map((_,i)=>[words.slice(0,i+1).join(' '),words.slice(i+1).join(' ')]);
    lines=candidates.sort((a,b)=>Math.max(...a.map(s=>s.length))-Math.max(...b.map(s=>s.length)))[0];
  }
  const width=t=>[...t].reduce((v,ch)=>v+(/[MW]/.test(ch)?1.06:/[ iIl.,';]/.test(ch)?.36:/[A-Z]/.test(ch)?.8:.62),0);
  const px=Math.min(lines.length>1?26:46,Math.floor(309/Math.max(...lines.map(width))));
  rect(0,0,512,128,body);
  const side=style===2||style===5;
  const cx=side?321:190, ox=side?82:432;
  const accent=[1,2,5,6].includes(style);
  if(accent){
    rect(side?0:362,0,151,128,fg);
    rect(side?147:359,0,5,128,key);
  }else{
    rect(16,13,479,3,key);
    rect(16,111,479,3,key);
    rect(364,25,2,75,key);
  }
  if(style===0||style===2){
    for(const x of [18,486])rect(x,20,6,87,key);
  }
  if(style===1||style===5){
    rect(cx-151,79,302,25,fg,1,2);
    text(cx,98,tag,16,body);
  }else if(style===4){
    rect(15,76,345,31,key);
    text(cx,97,tag,17,body);
  }else text(cx,98,tag,16,key);
  for(const [index,line] of lines.entries()){
    const y=lines.length===2?43+index*25:Math.min(67,51+px*.36);
    if(!pale)text(cx+2,y+2,line,px,'291B1C',font,800);
    text(cx,y,line,px,fg,font,800);
  }
  const color=accent?body:fg;
  text(ox,61,local,local.length>=9?17:local.length>=7?21:25,color,'Nirmala UI');
  text(ox,89,style%2?'CUTTACK':'CDA',15,color,'Arial',800);
  rect(4,4,504,5,'1A1310',.54);
  rect(4,10,504,1,'FFFEF1',.35);
  rect(6,119,500,4,'251915',.57);
  for(const x of [14,497])for(const y of [16,111])bolts(x,y);
  for(let i=0;i<31;i++)rect(rnd()*510,6,1+rnd()*4,8+rnd()*21,'483A30',rnd()*.084);
}

function ragged(){
  let x=rnd()*512,y=rnd()*365;
  const start='M'+x+' '+y;
  let p=start;
  for(let i=0;i<21;i++){
    x+=rnd()*7-3.66;y+=rnd()*5;
    p+=' L'+x+' '+y;
    if(rnd()<.18)shape('M'+x+' '+y+'l-6 7 -4 2 -1 6','514538',.71,.37);
  }
  shape(p,'604D3C',rnd()*.8+.45,.45);
}
function glass(k){
  const tint={glass:['263137','6E98A6','ACC1C0','5B7069','1C3439','1A2B2C'],
    glass2:['211D20','72624D','756950','302C2A','312C29'],
    glass3:['15252E','486770','586C63','263A35','1A221D'],
    glass4:['3D3031','987765','BCA48D','473D3B','2C2725']}[k];
  fill(tint);
  const warm=k==='glass2', bronze=k==='glass4', trees=k==='glass3';
  if(warm){
    gradient('drape',['48352F','A28769','DFBD8B','C4A270','6F4E3A','523F30'],true);
    for(let i=0;i<15;i++){
      const x=i*34;
      shape('M'+x+' 0l34 0q-22 191 -3 525h-35Q'+(x-15)+' 191 '+x+' 0Z','@drape',0,.81);
    }
    rect(0,0,512,512,'234457',.29);
  }
  // Reflections of the skyline, local low-rise parapets and cable bundles.
  let x=-30;
  const dim=warm?.30:trees?.40:.72;
  while(x<512){
    const w=61+rnd()*155,y=(trees?293:bronze?105:177)+rnd()*124;
    const c=pick(bronze?['735B47','5C5652','71544A']:['476169','3D5B5F','3A5559','5E7470']);
    rect(x,y,w,442,c,dim);
    rect(x+w*.62,y-19,29,20,'1F3030',dim*.73,5);
    for(let j=0;j<4;j++){
      const v=y+j*65;
      rect(x-1,v,w+2,6,'C8CFB8',dim*.67);
      rect(x+2,v+6,w-3,4,'263233',dim*.91);
      for(let u=x+9;u<x+w-18;u+=36){
        rect(u,v+17,22,36,'122023',dim*.90);
        rect(u+8,v+17,2,34,c,dim*.66);
      }
    }
    x+=w;
  }
  if(!warm)for(let i=0;i<3;i++)
    shape('M-35 '+(98+i*17)+'Q262 '+(136+i*18)+' 548 '+(58+i*28),'14242B',i?.99:2.64,.64);
  for(let i=0;i<(trees?20:9);i++){
    const x=rnd()*512,y=(trees?83:278)+rnd()*219;
    const c=pick(bronze?['39382E','434032','323127']:['152F2A','203833','1B3630','273E37']);
    shape('M'+x+' '+y+'l27 499','172728',5,.6);
    for(let j=0;j<134;j++){
      const angle=rnd()*6.283,r=Math.sqrt(rnd())*85;
      ring(x+r*Math.cos(angle),y+r*.76*Math.sin(angle),2+12*rnd(),c,0,warm?.075:.41);
    }
  }
  rect(0,0,512,512,bronze?'8E5634':'183A4B',warm?.21:.30);
  // Window glare and shadows under the chajja stay in pane space.
  shape('M13 0H190L0 291V0ZM304 0H388L84 512H8Z','E4F1EB',0,.063);
  shape('M394 0H415L113 512H96Z','F7F5EB',0,.089);
  for(let y=0;y<90;y+=2)rect(0,y,512,2,'0C1417',.49*(1-y/90)**2);
  rect(0,0,24,512,'16191C',.21);
  rect(485,0,4,512,'D9DFCC',.19);
}

function masonry(k){
  if(k==='terracotta'){
    rect(0,0,512,512,'704C36');
    for(let y=0;y<512;y+=81)for(let x=0;x<512;x+=129){
      rect(x,y,125,77,pick(['B35437','AE6043','AD553B','AC593F','B65F44']));
      rect(x,y,123,4,'E59061');
      rect(x,y+72,123,4,'813F2D');
      for(let a=9;a<76;a+=8){
        rect(x+1,y+a,122,3,'883E2C');
        rect(x+1,y+a+3,122,1,'CC805D');
      }
    }
  }else if(k==='plaster'||k==='cream'||k==='limewash'){
    fill(k==='plaster'?['C6BEB1','FFF9EC','FAF8F0','DAD3C3']:k==='limewash'?
      ['99907B','E8DFBC','F0E5C6','EEE6D9','B0AB93']:
      ['BEA581','E5CFA5','F3D8AA','C9AB81']);
    for(let i=0;i<68;i++){
      const x=rnd()*512,y=rnd()*63;
      shape('M'+x+' 0l0 '+y+'l'+(-2-rnd()*6)+' '+(rnd()*120)+'l-4 -134Z','6D573F',0,.05);
    }
    for(let i=0;i<240;i++)ring(512*rnd(),512-rnd()*49,1+4*rnd(),'5A5538',0,.105);
    for(let i=0;i<(k==='limewash'?13:3);i++)ragged();
    for(let i=0;i<94;i++){
      const x=rnd()*512,y=rnd()*512,r=Math.sqrt(rnd())*21;
      for(let j=0;j<17;j++)ring(x+rnd()*r,y+rnd()*r*.31,.44+rnd()*1.21,'635548',0,.16);
    }
  } else if(k==='brick'||k==='tiles'||k==='stone'){
    const t=k==='tiles',stone=k==='stone';
    const palette=t?['E5DCC8','D9C8B1','DCCEB5','DECBB9','E7D3C1']:stone?
      ['685D51','A39177','C1A789','916C4E','847567','94806A','B6A58E','B9B3A7']:
      ['A0553A','C0673C','BC6743','A75639','8B4C3C','AF5C44','B0674D'];
    rect(0,0,512,512,t?'A39982':stone?'4F4840':'D0BDA4');
    const h=t?63:stone?23:34;
    for(let j=0;j*h<512;j++){
      let x=t?-28:-(j%2)*42;
      while(x<512){
        const w=stone?48+Math.floor(132*rnd()):t?108:89;
        const y=j*h;
        rect(x,y,w-2,h-2,pick(palette),1,stone?1:2);
        rect(x+2,y,w-3,2,'FFF2DA',.38);
        rect(x,y+h-5,w-2,3,'382822',t?.10:.31);
        rect(x+w-4,y+1,2,h-4,'26241D',.32);
        if(stone)for(let i=0;i<12;i++)rect(x+12*rnd(),y+(h-7)*rnd(),w*.75*rnd(),rnd()*3,'312623',rnd()*.14);
        x+=w;
      }
    }
  } else if(k==='marble'){
    fill(['D7CEC0','F2EDE1','CED2CF','E4E0D3']);
    for(let i=0;i<18;i++){
      let x=-318+rnd()*860, d='M'+x+' 0';
      for(let j=0;j<38;j++)d+='l'+(rnd()*26-5)+' 14';
      shape(d,'68584A',rnd()*6+.7,rnd()*.157);
      shape(d,'FFFFF5',.92,.55);
    }
  } else if (k==='concrete'){
    fill(['B3AC9D','D2CCBD','9C988D']);
    for(let i=0;i<350;i++)ring(rnd()*512,rnd()*512,.4+rnd()*2.4,'413833',0,rnd()*.4);
  }
}
function wood(k){
  const bark=k==='bark';
  fill(bark?['625247','786153','473930']:['542D1D','B07146','7C4626'],true);
  for(let i=0;i<440;i++){
    let x=rnd()*512, y=rnd()*624-112;
    let d='M'+x+' '+y;
    for(let j=0;j<12;j++)d+='l'+((rnd()-.5)*(bark?13:4))+' '+(rnd()*20);
    shape(d,pick(['30251B','D99456','5D381D','2C221A']),.75+rnd()*(bark?8:2.1),.18+rnd()*.32);
  }
  if(!bark){
    for(let i=0;i<8;i++){
      const x=12+70*i;
      rect(x,0,6,512,'3A2314',.70);
      rect(x+6,0,3,512,'E9AD79',.70);
    }
    for(let i=0;i<2;i++){
      const y=22+245*i;
      rect(5,y,500,8,'352317',.88);
      rect(0,y+8,512,12,'BF7943',.90);
      rect(0,y+19,512,3,'D7A66D');
    }
  }
}
function fittings(k){
  if(k==='curtain'){
    fill(['17252B','4D7585','8DA7A3','3C5756','1E2C36','1B272A']);
    for(let i=0;i<26;i++){
      let x=26*i-40, y=130+rnd()*140;
      rect(x,y,62,410,pick(['255060','3F5250','526361','356468']),.76);
      rect(x,y,59,4,'B4B5A7',.33);
      for(let j=0;j<4;j++)rect(x+9,y+j*43+14,19,21,'1B292F',.72);
    }
    for(let i=0;i<3;i++)shape('M-25 '+(166+i*41)+'q260 152 620 -32','102021',2,.6);
    for(let i=0;i<65;i++)ring(rnd()*512,344+rnd()*180,16+rnd()*49,pick(['233633','213031','283C39']),0,.61);
    if(k==='curtain'){
      gradient('fold',['4E4337','796454','DFD3B1','D5BF9F','655446'],true);
      for(let i=0;i<12;i++)rect(i*43,0,43,518,'@fold',.85);
      for(let i=0;i<20;i++)rect(0,i*26,512,2,'FFFFFF',.07);
    }
    shape('M13 0H190L0 291V0ZM304 0H388L84 512H8Z','E4F1EB',0,.095);
    shape('M394 0H415L113 512H96Z','FFFFFF',0,.099);
    rect(0,0,512,20,'171A1D',.43);
    rect(0,0,14,512,'15191C',.37);
  } else if(k==='metal'||k==='gate'||k==='shutter'){
    const gate=k==='gate',down=k==='shutter';
    fill(['676765','DDDFD7','A6A8A8','CCCBC2','898780']);
    if(gate)wood('timber');
    const p=down?17:gate?53:38;
    gradient('flute',['464747','80898A','B6BCBC','DCDCDA','ABAFA9','A6A8A4','626664'],!down);
    for(let i=0;i<513;i+=p){
      if(!gate)rect(down?0:i,down?i:0,down?512:p,down?p:512,'@flute',.68);
      else {
        rect(i-8,0,16,512,'2B3534');
        rect(i-8,0,2,512,'90999B');
      }
    }
    if(gate){
      for(let j of [28,247,460]){
        rect(0,j,512,23,'25302F');
        rect(0,j+2,512,2,'7A857E');
        for(let i=53;i<510;i+=53)bolts(i,j+11);
      }
      for(let i=53;i<510;i+=53)shape('M'+i+' 132l26 118 -26 121 -26 -121Z','CAB08C',4);
    }else{
      for(let i=0;i<40;i++){
        let x=rnd()*512,y=420+rnd()*96;
        rect(x,y,2+rnd()*5,108,'7A441D',rnd()*.54);
      }
      for(let y of [27,243,470])for(let x of [27,481])bolts(x,y);
    }
  }else if(k==='grille'){
    fill(['362E26','52463D','322B26']);
    for(let i=0;i<9;i++)for(let j=0;j<10;j++){
      const x=i*64,y=j*56;
      shape('M'+x+' '+y+'l32 28 -32 28 -32 -28Z','131918');
      shape('M'+x+' '+y+'l32 28 -32 28 -32 -28Z','7F7666',13);
      shape('M'+x+' '+y+'l32 28 -32 28 -32 -28Z','D1C5A9',8);
    }
  }else if(k==='ac'){
    fill(['D2CDC0','F4F0DF','C3BFAA']);
    for(let i=0;i<24;i++)rect(363,132+i*11,99,6,'786F60');
    rect(350,54,116,52,'DFEBE5');
    rect(350,54,26,52,'176082');
    rect(350,54,26,9,'B8452C');
    for(let i=0;i<4;i++)rect(386,63+9*i,67,3,'797876');
    // Condenser ellipse fits the 1.62 aspect of the installed unit.
    markup+='<g transform="translate(181 253) scale(.665 1)">';
    ring(0,0,220,'EBE6D4');
    ring(0,0,213,'5C625C');
    ring(0,0,204,'242D2F');
    for(let i=0;i<5;i++)markup+='<path d="M0 0 Q-72 -50 -114 -134 Q-23 -221 13 -179 L37 -29 Z" fill="#424C4B" transform="rotate('+i*72+')"/>';
    for(let i=28;i<214;i+=13)ring(0,0,i,'ACA897',4,.95);
    for(let i=0;i<12;i++)shape('M0 0L'+211*Math.sin(i*Math.PI/6)+' '+211*Math.cos(i*Math.PI/6),'DEDCCA',4);
    ring(0,0,41,'BAB8AB');
    ring(0,0,14,'82796D');
    markup+='</g>';
    for(const x of [23,483])for(const y of [38,476])bolts(x,y);
    rect(331,11,4,490,'82796D',.42);
  }
}
function goods(k){
  fill(['221F1B','433A2D','201B1B']);
  const pastries=['D68523','FFDF91','E6A854','FFF1BF','D99D46','B75525'];
  for(let j=0;j<4;j++){
    const y=124+j*121;
    rect(0,y-12,512,19,'1D1615');
    rect(0,y-10,512,10,'A37552');
    rect(0,y-8,512,2,'E4BA8D');
    if(k==='produce'||k==='sweets'){
      for(let i=0;i<3;i++){
        let x=13+i*164,c=k==='sweets'?pick(pastries):pick(['DD562E','56813B','A8AA37','9C5438','EB9B25']);
        rect(x,y-47,155,35,k==='produce'?'93603F':'B3B4A2');
        for(let row=0;row<3;row++){
          for(let a=0;a<6;a++){
            let u=x+15+a*24+rnd()*4,v=y-76+row*19+rnd()*8;
            ring(u+2,v+2,14,'39231F',0,.74);
            ring(u,v,12.5,c);
            ring(u-4,v-4,5,'FFE7A4',0,.37);
            if(k==='produce')ring(u-2,v-7,3,'586622');
          }
        }
        rect(x+52,y-32,54,16,'F9DE9D');
        rect(x+61,y-26,37,4,'6C563E');
      }
    }else if(k==='fabric'){
      for(let i=0;i<4;i++){
        let u=10+i*125;
        for(let a=0;a<5;a++){
          let v=y-31-a*19;
          rect(u,v,112,18,pick(stock),1,6);
          rect(u+79,v,10,18,'F2DA8D',.78);
          rect(u+97,v,3,18,'FFE7AF',.70);
          rect(u+4,v+13,108,4,'2C1E1B',.4);
        }
      }
    }else{
      let x=9;
      while(x<490){
        const w=k==='books'?12+Math.floor(12*rnd()):k==='phones'?49:k==='boxes'?76:k==='snacks'?41:24+Math.floor(rnd()*21);
        const h=Math.floor(56+rnd()*42),u=y-12-h,c=pick(stock);
        if(k==='drinks'){
          rect(x+5,u+4,w-10,29,c);
          rect(x+4,u,w-8,9,'CDCDC2');
          rect(x,u+16,w,h-16,c,1,7);
          rect(x+1,u+34,w-2,23,'DDD1A9');
          rect(x+4,u+20,4,h-24,'FFFAE4',.31);
        }else if(k==='phones'){
          rect(x,u-3,w,h+3,'D8D3C7',1,3);
          rect(x+6,u,w-12,h-11,'1C2426',1,4);
          rect(x+9,u+5,w-18,h-22,c,1,2);
          shape('M'+(x+9)+' '+(u+5)+'h22l-22 35Z','FFFFFF',0,.27);
        }else if(k==='boxes'){
          for(let off of [0,41]){
            rect(x,y-51-off,w,38,c);
            rect(x-1,y-51-off,w+2,10,'1D201D',.53);
            rect(x+11,y-36-off,w-33,14,'DFD7BE');
            rect(x+14,y-33-off,18,4,'44392C');
          }
        }else{
          rect(x,u,w,h,c,1,k==='snacks'?6:1);
          rect(x+1,u+3,w-2,3,'FFE4A7',.67);
          rect(x+1,u+h-7,w-2,6,'4B3426',.41);
          rect(x+1,u+10,w-2,12,'ECE1BA',.95);
          rect(x+w*.20,u+13,w*.59,4,'764A36');
          if(k!=='books')ring(x+w*.5,u+38,w*.31,pick(['FFCE6F','E0BC66','F2D9B2']));
          rect(x+1,u+4,3,h-6,'FFFFFF',.17);
        }
        rect(x+w-4,u,5,h,'181616',.32);
        if(k==='snacks'){
          shape('M'+(x+1)+' '+(u+12)+'l'+(w-2)+' 5v7l-'+(w-2)+' -2Z','AE3024');
          text(x+w*.5,u+21,pick(['Mix','Crisp','Dal','Bite']),9,'FFF4D2');
          for(let t=0;t<7;t++)rect(x+1+t*5,u,2,6,'F8EAB9',.38);
        }
        if(k==='shelves'||k==='drinks'){
          text(x+w*.5,u+(k==='shelves'?20:49),pick(['TEA','OIL','SODA','RICE']),7,'762321');
          rect(x+4,u+31,1.6,h*.26,'FFFFFF',.52);
        }
        if(k==='books'){
          for(let t=0;t<5;t++)rect(x+2,u+32+t*3,w-5,1,'F4E7C1',.62);
          rect(x+4,u+h-12,w-8,3,'F4E7C1');
        }
        x+=w+(k==='books'?1:5);
      }
    }
  }
}
const materials=['plaster','tiles','marble','timber','glass','ac','grille','brick',
 'gate','curtain','stone','cream','concrete','metal','shutter','bark',
 'shelves','snacks','sweets','boxes','fabric','drinks','produce','books',
 'phones','dirt','white','glass2','glass3','glass4','limewash','terracotta'];
const inputs=path.join(root,'../public/surface/cuttack');
const base=Object.fromEntries(await Promise.all(['sand','gravel','concrete'].map(async name=>[
  name, await sharp(path.join(inputs,name+'-albedo.webp')).resize(512,512).removeAlpha().raw().toBuffer()
])));
async function raster(x,y,k,h=512) {
  let svg='<svg xmlns="http://www.w3.org/2000/svg" width="512" height="'+h+'">'+markup+'</svg>';
  const bytes=await sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer();
  const signs=h!==512;
  const plaster=['plaster','limewash','cream'].includes(k);
  const capillary=patch(11,184), fleck=patch(3,3), mineral=patch(30,13);
  const grain=patch(5,6), mottling=patch(61,67), water=patch(7,97);
  let material=base.concrete;
  const rough=['concrete','stone','bark','brick','tiles','plaster','marble','cream','limewash','terracotta','dirt'].includes(k);
  if(k==='stone'||k==='bark'||k==='brick')material=base.gravel;
  for(let i=0;i<h;i++)for(let j=0;j<cell;j++){
    let to=((y+i)*size+x+j)*3, u=(i*cell+j)*3;
    const shadow=water(j,i), stain=mottling(j,i), speckle=grain(j,i);
    const tex=plaster?0:(material[u]-176)*.53;
    const coarse=rnd()-.50;
    let g=signs?stain*6+coarse*12+shadow*2+speckle*3:
      rough?tex+coarse*29+shadow*8+stain*12+speckle*9:coarse*17+stain*7+shadow*3+speckle*4;
    if(rough)g-=Math.max(0,(i-398)/114)*(13+14*shadow);
    if(plaster){
      const damp=(capillary(j,i)+.4*shadow+.23*fleck(j,i)+.32*stain);
      const peeling=fleck(j,i)*.44+mineral(j,i)*.73+speckle*.32;
      const spread=Math.max(0,.84-i/187)+Math.max(0,i/149-2.53);
      const runoff=Math.max(0,damp-.20)*spread;
      g+=coarse*9+peeling*11-runoff*(k==='limewash'?112:58);
      if(peeling>.53&&runoff>.12)g-=39;
      if(peeling>.78&&runoff>.075)g+=29;
    }
    if(i<62&&['shelves','snacks','sweets','fabric','books','phones','drinks','boxes'].includes(k))
      g-=(1-i/62)*26;
    for(let c=0;c<3;c++){
      let m=bytes[u+c];
      if(k==='dirt'){
        m=base.sand[u+c]*.56+base.gravel[u+c]*.32+stain*(c===1?15:9);
        g=coarse*24+speckle*14+stain*12;
      }
      rgb[to+c]=k==='white'?255:clamp(m+g);
    }
  }
  uv[k]=[x+8,y+8,cell-16,h-16];
}

// Supersample the small bilingual lettering. A six-pixel border in each
// 340 by 88 cell helps isolate distant mip levels from the adjacent sign.
async function renderPlate(slot) {
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="256" viewBox="0 0 512 128">'+markup+'</svg>';
  const bytes=await sharp(Buffer.from(svg)).resize(signWidth,signHeight,{fit:'fill'}).removeAlpha().raw().toBuffer();
  const x=slot%12*signWidth,y=Math.floor(slot/12)*signHeight;
  if(y+signHeight>2048)throw Error('Too many signs');
  const scuff=patch(4,38);
  for(let i=0;i<signHeight;i++)for(let j=0;j<signWidth;j++){
    const dst=((y+i)*size+x+j)*3,src=(i*signWidth+j)*3;
    const v=(rnd()-.5)*10+scuff(j,i)*6;
    for(let c=0;c<3;c++)rgb[dst+c]=clamp(bytes[src+c]+v);
  }
  return [x+6,y+6,signWidth-12,signHeight-12];
}
const first=2048, designs=catalogue(plan);

const signMap={};
let nearest=Infinity;
for(const sign of designs){
  seed=sign.entries[0][6];markup='';
  paintSign(sign);
  const coords=await renderPlate(sign.slot);
  for(const row of sign.entries){
    const key='sign'+row[6];
    if(uv[key])throw Error('Duplicate site '+key);
    uv[key]=coords;
    signMap[key]={label:sign.name,category:sign.tag??sign.name,verified:!!sign.verified,
      ...(sign.verified?{name:sign.name}:{}),trade:sign.k,sector:row[7]-20,cell:sign.slot,x:row[0],z:row[2]};
    for(const other of sign.entries)if(other!==row)
      nearest=Math.min(nearest,Math.hypot(row[0]-other[0],row[2]-other[2]));
  }
}
for(const [id,[name,label,color]] of [
    ['roadName','Dr Tonpe Road','075343'], ['plantation','PLANTATION','29492D'],
    ['cda','CDA     •     CUTTACK','233D63'],['market','SLOW    /    MARKET','A0432A']
  ].entries()){
  markup='';
  rect(0,0,512,128,color);
  rect(10,10,492,108,'E8EDDE',1,9);
  rect(14,14,484,100,color,1,7);
  text(256,69,label,id===0?46:38,'FAF8E8');
  text(256,98,['C D A    •    C U T T A C K','KEEP THE RESERVE CLEAN','MARKAT NAGAR','WATCH FOR PEDESTRIANS'][id],17,'EEF2D6');
  uv[name]=await renderPlate(264+id);
}
for(const [i,k] of materials.entries()){
  seed=3201+i;markup='';
  if(i>=16&&i<=24)goods(k);
  else if(k.startsWith('glass'))glass(k);
  else if(k==='bark'||k==='timber')wood(k);
  else if(k==='dirt'||k==='white')rect(0,0,512,512,'FFFFFF');
  else if(['plaster','concrete','tiles','stone','brick','cream','marble','limewash','terracotta'].includes(k))masonry(k);
  else fittings(k);
  await raster(i%8*cell,first+Math.floor(i/8)*cell,k);
}
const atlas=()=>sharp(rgb,{raw:{channels:3,width:size,height:size}});
const file=path.join(assets,'atlas.webp');
await atlas().webp({quality:93,smartSubsample:true,effort:5}).toFile(file);
fs.writeFileSync(path.join(assets,'uv.json'),JSON.stringify(uv,null,2)+'\n');
fs.writeFileSync(path.join(qa,'sign-map.json'),JSON.stringify(signMap,null,2)+'\n');
await sharp(file).extract({left:0,top:0,width:signWidth*4,height:signHeight*6}).png().toFile(path.join(qa,'signs.png'));
await sharp(file).extract({left:0,top:first,width:size,height:2048}).resize(1536).png().toFile(path.join(qa,'surfaces.png'));
const featured=designs.filter(d=>d.verified);
if(featured.length) {
  const imgs=await Promise.all(featured.map(async({slot},i)=>({
    input:await sharp(file).extract({left:slot%12*signWidth,top:Math.floor(slot/12)*signHeight,width:signWidth,height:signHeight}).png().toBuffer(),
    top:Math.floor(i/4)*signHeight,left:i%4*signWidth
  })));
  await sharp({create:{width:signWidth*4,height:signHeight*Math.ceil(featured.length/4),channels:3,background:'#222'}})
    .composite(imgs).png().toFile(path.join(qa,'places.png'));
}
console.log('Wrote',designs.length,'designs,',Object.keys(signMap).length,'sites,',materials.length,'materials, minimum sign separation',nearest.toFixed(1),'metres');
