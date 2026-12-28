// SPDX-License-Identifier: AGPL-3.0-or-later
// Reusable details for the first rows of each tile's market atlas. Generated
// once in memory, then copied into each sign canvas in one operation.
import { CELL_W as W, CELL_H, COLUMNS, SIGN_ROW } from './bazaar-geometry';

const H=CELL_H*3;
const fabric=['#bb4241','#ba761e','#b4afa9','#20757a','#608090','#c59c52','#924765','#90738b','#718e4c'];
let cached:HTMLCanvasElement | undefined;
export function marketFittings() {
  if(cached)return cached;
  const canvas=document.createElement('canvas');
  canvas.width=W*COLUMNS; canvas.height=SIGN_ROW*CELL_H;
  const ctx=canvas.getContext('2d',{alpha:false})!;
  let seed=490;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223|0)>>>0)/4294967296;
  const pick=()=>fabric[Math.floor(rand()*fabric.length)];
  function rect(x:number,y:number,w:number,h:number,color:string|CanvasGradient) {
    ctx.fillStyle=color;ctx.fillRect(x,y,w,h);
  }
  rect(0,0,canvas.width,CELL_H,'white');
  for(let id=0;id<16;id++) {
    ctx.save();
    ctx.translate(id%COLUMNS*W,CELL_H+Math.floor(id/COLUMNS)*H);
    ctx.beginPath();ctx.rect(0,0,W,H);ctx.clip();
    if(id<12) {
      const glass=[0,1,8,10].includes(id);
      const food=[3,4].includes(id);
      rect(0,0,W,H,glass?'#506167':food?'#806149':'#593e34');
      rect(4,20,W-8,H-27,glass?'#263338':'#372520');
      // Shelf shadows, individual cartons, bottles, jewellery and folded
      // saris. These subtleties mip away when the driver is further out.
      for(let y=43;y<H;y+=31) {
        for(let x=6;x<W-10;) {
          const w=8+Math.floor(rand()*13),h=11+rand()*12;
          if(id===7||id===5) {
            for(let k=0;k<4;k++) {
              rect(x+rand()*4,y-6*k-6,33,5,pick());
              rect(x+4,y-6*k-5,2,4,'#f7d897');
            }
            x+=37;
          } else if(id===8||id===1) {
            rect(x,y-19,22,18,'#192024');
            ctx.strokeStyle=id===8?'#f5cf8c':'#b4ccda';ctx.lineWidth=1.5;
            ctx.beginPath();ctx.arc(x+11,y-17,7,0,Math.PI);ctx.stroke();
            rect(x+10,y-12,3,5,'#eadfa5');x+=26;
          } else if(id===11){
            rect(x,y-8,23,8,pick());rect(x+13,y-13,10,10,'#916343');
            rect(x,y-3,23,2,'#ddd3b4');x+=27;
          } else if(food||id===9) {
            rect(x,y-h,w,h,pick());rect(x+2,y-h-4,w-4,4,'#ddd6c6');
            rect(x+1,y-h*.68,w-2,h*.4,'#ede1ce');rect(x+1,y-h,2,h,'#fffee54a');
            x+=w+3;
          } else {
            rect(x,y-h,w,h,glass?'#c0bdb6':pick());
            rect(x+2,y-h+2,w-4,h*.46,pick());
            rect(x+2,y-3,w*.5,1,glass?'#303d49':'#f1c990');
            rect(x+w-3,y-h,3,h,'#32151559');x+=w+2;
          }
        }
        rect(0,y,W,5,glass?'#93a1a6':'#987455');
        rect(0,y+1,W,2,'#fffde154');rect(0,y+5,W,4,'#120e0bac');
      }
      for(let x=0;x<W;x+=73){
        rect(x,0,4,H,'#150e0c6e');
        rect(x+1,0,2,H,glass?'#9daaab':'#ab8054');
      }
      const shade=ctx.createLinearGradient(0,0,0,H);
      shade.addColorStop(0,'#140d09e0');shade.addColorStop(.33,'#2a1b1228');shade.addColorStop(1,'#090807bc');
      rect(0,0,W,H,shade);
      if(glass){
        ctx.save();ctx.transform(1,0,-.39,1,0,0);
        for(const x of [22,123,210]) {
          rect(x,0,21,H,'#c4f5ff20');rect(x+25,0,5,H,'#e4fcff33');
        }
        ctx.restore();
      }
      rect(35,10,154,4,'#fff5da');rect(31,7,162,10,'#fff7c633');
    } else {
      // Galvanised returns, painted masonry, layered local notices, wood.
      rect(0,0,W,H,id===15?'#bfa081':'#ede6dd');
      for(let i=0;i<450;i++) {
        rect(rand()*W,rand()*H,1+rand()*7,rand()*19,rand()>.5?'#3c211512':'#ffffff1c');
      }
      if(id===12||id===15) {
        for(let x=3;x<W;x+=id===12?13:33) {
          rect(x,0,3,H,'#3a302967');rect(x+3,0,2,H,'#ffffff90');
          for(const y of [13,92,174]) rect(x+7,y,3,2,'#473b37');
        }
      } else if(id===13) {
        for(let i=0;i<9;i++) {
          ctx.save();ctx.translate((i%3)*74+4+rand()*8,Math.floor(i/3)*60+3);
          ctx.rotate((rand()-.5)*.16);
          const ink=pick();
          rect(0,0,63,54,'#e0cca4');rect(2,2,59,16,ink);
          ctx.fillStyle='#fff8dd';ctx.textAlign='center';ctx.font='bold 10px Arial';
          ctx.fillText(['MELA','SALE','BAZAAR'][i%3],31,14,58);
          rect(3,21,20,28,ink);
          for(let j=0;j<5;j++)rect(26,22+j*5,20+rand()*12,2,'#5a423e');
          ctx.restore();
        }
      }
      for(let j=0;j<2;j++) {
        const shade=ctx.createLinearGradient(0,0,j?0:W,j?H:0);
        shade.addColorStop(0,'#22191599');shade.addColorStop(.25,'#22191500');
        shade.addColorStop(.7,'#22191500');shade.addColorStop(1,'#22191588');
        rect(0,0,W,H,shade);
      }
    }
    ctx.restore();
  }
  return cached=canvas;
}
