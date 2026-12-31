// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';

type Cell={id:string,x:number,z:number,bounds:number[],distance:number,mesh?:T.Mesh,failures:number};

// The garage owns one atlas across respawns. Avoid keeping a queue of
// large, detached images alive until a later garbage collection.
let atlas:Promise<T.Texture>|undefined;
function texture(){
  return atlas??=new T.TextureLoader().loadAsync('/cda/atlas.webp')
    .catch(e=>{atlas=undefined;throw e});
}
export async function attachCda(world:T.Group,spawn:{x:number,z:number},signal:AbortSignal,revision:string,renderer:T.WebGLRenderer){
  const [plan,map]=await Promise.all([
    fetch('/cda/index.json',{signal}).then(r=>r.json()),
    texture()
  ]);
  if(signal.aborted || plan.revision!==revision){
    signal.throwIfAborted();
    throw Error('CDA survey and road versions differ');
  }
  const cells:Cell[]=plan.cells,byId=new Map(cells.map(c=>[c.id,c]));
  map.colorSpace=T.SRGBColorSpace;
  map.anisotropy=4;
  // Upload and generate mips during the loading screen even if the camera
  // initially faces an empty road. Keep the atlas for the garage lifetime.
  renderer.initTexture(map);
  const material=new T.MeshStandardMaterial({map,side:T.DoubleSide,vertexColors:true,roughness:.86});
  const worker=new Worker('/_next/static/geometry.js',{type:'module'});
  const active=new Set<string>(),start=new Set<string>();
  const queue:Cell[]=[];
  const group=new T.Group();
  group.name='CDA • street elevations';
  world.add(group);
  let px=Infinity,pz=Infinity;
  let resolve!:()=>void,reject!:(e:unknown)=>void;
  let loading=true,stopped=false;
  const ready=new Promise<void>((yes,no)=>{resolve=yes;reject=no});
  function pump(){
    while(!stopped && queue.length && active.size<3){
      const next=queue.shift()!;
      active.add(next.id);
      worker.postMessage({id:next.id});
    }
    if(loading&&!start.size){loading=false;resolve()}
  }
  function show(c:Cell){
    c.mesh!.visible=c.distance<139*139;
    c.mesh!.castShadow=c.distance<48*48;
  }
  function update(x:number,z:number){
    if((x-px)**2+(z-pz)**2<25)return;
    px=x;pz=z;
    queue.length=0;
    for(const c of cells){
      const u=x-c.x,v=z-c.z,b=c.bounds;
      const d=c.distance=Math.max(0,b[0]-u,u-b[3])**2+Math.max(0,b[2]-v,v-b[5])**2;
      if(c.mesh){
        if(d>315*315){
          group.remove(c.mesh);
          c.mesh.geometry.dispose();
          c.mesh=undefined;
        }else show(c);
      }else if(!active.has(c.id) && d<223*223 && !(c.failures>=3)){
        if(loading && d<150*150)start.add(c.id);
        queue.push(c);
      }
    }
    queue.sort((a,b)=>a.distance-b.distance);
    pump();
  }
  worker.onerror=e=>{console.error(e.message);reject(Error(e.message))};
  worker.onmessage=({data:{id,buffers,error}})=>{
    if(stopped)return;
    const c=byId.get(id)!;
    active.delete(id);
    if(error){
      c.failures=(c.failures||0)+1;
      if(c.failures<3)queue.unshift(c);
      else{console.error(error);if(start.has(id))reject(Error(error))}
      pump();return;
    }
    start.delete(id);
    if(c.distance<315*315){
      const g=new T.BufferGeometry();
      const attr=(a:Int16Array|Int8Array|Uint8Array,n:boolean)=>
        new T.InterleavedBufferAttribute(new T.InterleavedBuffer(a,4),3,0,n);
      g.setAttribute('position',attr(new Int16Array(buffers[0]),false));
      g.setAttribute('normal',attr(new Int8Array(buffers[1]),true));
      g.setAttribute('color',attr(new Uint8Array(buffers[2]),true));
      g.setAttribute('uv',new T.BufferAttribute(new Uint16Array(buffers[3]),2,true));
      g.setIndex(new T.BufferAttribute(new Uint32Array(buffers[4]),1));
      const b=c.bounds;
      const corner=(i:number)=>new T.Vector3(b[i],b[i+1],b[i+2]).multiplyScalar(400);
      g.boundingBox=new T.Box3(corner(0),corner(3));
      g.boundingSphere=g.boundingBox.getBoundingSphere(new T.Sphere());
      const mesh=c.mesh=new T.Mesh(g,material);
      mesh.name='CDA_Blender_'+id;
      mesh.position.set(c.x,0,c.z);
      mesh.scale.setScalar(.0025);
      mesh.receiveShadow=true;
      mesh.updateMatrix();
      mesh.matrixAutoUpdate=false;
      show(c);
      group.add(mesh);
    }
    pump();
  };
  function stop(){
    if(stopped)return;
    stopped=true;
    worker.terminate();
    delete world.userData.cda;
    world.remove(group);
    for(const c of cells)c.mesh?.geometry.dispose();
    material.dispose();
    if(loading)reject(signal.reason);
  }
  signal.addEventListener('abort',stop,{once:true});
  world.userData.cda=update;
  update(spawn.x,spawn.z);
  await ready;
}

type FetchGlb=(url:string,signal:AbortSignal)=>Promise<T.Group>;
export function attachTonpe(world:T.Group,spawn:{x:number,z:number},signal:AbortSignal,load:FetchGlb){
  const parts:[T.Mesh,number,number,number][]=[];
  let pending:Promise<void>|undefined;
  async function read(){
    const section=await load('/tonpe/tonpe.glb',signal);
    section.position.set(-5700,0,-1600);
    const textures=new Set<T.Texture>();
    section.traverse(obj=>{
      if(!(obj instanceof T.Mesh))return;
      obj.receiveShadow=true;
      obj.material.map.anisotropy=4;
      textures.add(obj.material.map);
      obj.geometry.computeBoundingSphere();
      obj.updateMatrix();
      obj.matrixAutoUpdate=false;
      const b=obj.geometry.boundingSphere.clone().applyMatrix4(obj.matrix);
      parts.push([obj,b.center.x-5700,b.center.z-1600,b.radius]);
    });
    if(!parts.length)throw Error('No Blender chunks in model');
    if(signal.aborted){for(const t of textures)t.image?.close?.();return}
    signal.addEventListener('abort',()=>{for(const t of textures)t.image?.close?.()},{once:true});
    world.add(section);
  }
  function range(x:number,z:number){
    if(!pending){
      const u=x+5195.793,v=z+1421.473;
      const s=-.93049*u-.36632*v;
      const d=.36632*u-.93049*v;
      if(d*d+Math.max(0,-s,s-1157)**2>365*365)return;
      pending=read();
      pending.catch(e=>{if(!signal.aborted)console.error(e)});
    }
    for(const [part,cx,cz,r] of parts){
      const d=(x-cx)**2+(z-cz)**2;
      part.visible=d<(r+151)**2;
      part.castShadow=d<(r+52)**2;
    }
  }
  world.userData.tonpe=range;
  range(spawn.x,spawn.z);
  return pending;
}
