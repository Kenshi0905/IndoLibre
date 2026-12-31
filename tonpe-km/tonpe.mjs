// SPDX-License-Identifier: AGPL-3.0-or-later
// A reversible test overlay. Neither the production client nor its map is edited.
import { createServer } from 'node:http';
import { readFileSync, statSync, createReadStream, mkdirSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strict as assert } from 'node:assert';

const here = fileURLToPath(new URL('.',import.meta.url));
const source = resolve(here,'..');
export const dist = join(source,'dist');
export const overlay = join(here,'overlay');
export const port = 4196;
const sites=JSON.parse(readFileSync(join(here,'sites.json'),'utf8'));
const modulePath=name=>JSON.stringify(join(here,'src',name));
const asset = join(here,'assets/tonpe.glb');
const outputs = new Set(['/_next/static/sim.js','/_next/static/sim.css','/_next/static/tile-worker.js']);
export function getFile(root,pathname) {
  if(['/tonpe/tonpe.glb','/tonpe/road.webp','/tonpe/botany.webp','/tonpe/shade.webp','/tonpe/soil.webp'].includes(pathname))return join(here,'assets',pathname.slice(7));
  if(!pathname.startsWith('/') || /[\\:\0]/.test(pathname) || pathname.split('/').includes('..'))return '';
  const base=outputs.has(pathname)?overlay:resolve(root);
  const file=resolve(base,'.'+(pathname==='/'?'/index.html':pathname));
  return file.startsWith(base+sep)?file:'';
}
function replace(text,needle,value) {
  assert.equal(text.split(needle).length,2,'Check the installed release for '+needle);
  return text.replace(needle,()=>value);
}
function overrides() {
  const verge={};
  for(const row of JSON.parse(readFileSync(join(here,'assets/verge.json'),'utf8'))){
    const tile='tile_'+Math.floor(row[0]/500)+'_'+Math.floor(row[2]/500);
    (verge[tile]??=[]).push(row);
  }
  return {
    'tile-streamer.ts'(text){
      // Reserve the union of the normal 3x3 collision neighbourhoods along
      // the route. Avoid a burst of worker registration on each tile seam.
      const marker='radius = Math.max(1, Math.floor(radius));';
      text=replace(text,marker,`${marker}
        const corridor=!m.synthetic && m.roadGraphSha256===${JSON.stringify(sites.revision)}
           && p.x<=-5100 && p.x>=-6390 && Math.abs((p.z+1421.473)-.39368*(p.x+5195.793))<135;
        if(corridor)for(let x=-14;x<=-10;x++)for(let z=-5;z<=-2;z++){
          if(z===-2 && x< -12)continue;
          if(Math.max(Math.abs(x-cx),Math.abs(z-cz))<=1)continue;
          const id=tileId(x,z),tile=m.tiles[id];
          if(tile)jobs.push({id,tile,kind:'collider',priority:1.5});
        }`);
      const line="const kind = distance <= 150 ? 'lod0' : distance <= 500 ? 'lod1' : 'lod2';";
      text=replace(text,line,`
        const pinned=corridor
          && ((x===-11||x===-12)&&(z===-3||z===-4) || x===-13 && z===-4);
        if(pinned){
          jobs.push({id,tile,kind:'lod0',priority:2.5});
          if(distance>150)jobs.push({id,tile,kind:distance<=500?'lod1':'lod2',priority:3});
          continue;
        }
        ${line}`);
      return replace(text,"if (kind !== job.kind) this.remove(job.id + '/' + kind);",
        "if (kind !== job.kind && !this.wanted.has(job.id + '/' + kind)) this.remove(job.id + '/' + kind);");
    },
    'city-sky.ts'(text){
      text=replace(text,"this.sky?.setQuality(driving ? quality : 'low', false);",`
        this.sky?.setQuality(driving ? (this.postAA && !plan.ultra && quality==='high' ? 'medium':quality) : 'low', false);`);
      const line='if (plan.bloom && !this.glowPass) {';
      text=replace(text,line,`
        const useGlow=plan.bloom && (!this.postAA || plan.ultra || this.time==='night' || this.time==='golden');
        if (useGlow && !this.glowPass) {`);
      text=replace(text,'this.glowPass.enabled = plan.bloom;', 'this.glowPass.enabled = useGlow;');
      return replace(text,"this.postAA && quality === 'medium'","this.postAA && !plan.ultra && (quality==='medium'||quality==='high')");
    },
    'vegetation.ts'(text) {
      const fn='function model(kind: Kind, far: boolean) {';
      // Keep shadow casters within 53m and give the visibility cone slack
      // through turns. Refresh only when a camera change may expose trees.
      text=replace(text,'(134+rank(p)*56)**2','((kind==="shrub"?54:kind==="grove"?79:107)+rank(p)*31)**2');
      text=replace(text,'let prevX=Infinity,prevZ=Infinity,prevN=-1;', 'let prevX=Infinity,prevZ=Infinity,prevN=-1,prevAngle=Infinity;');
      text=replace(text,'type Refresh =', 'let bearing=0,fan=1.72; type Refresh =');
      text=replace(text,'if((prevX-x)**2+(prevZ-z)**2<64 && count===prevN) return;',`
        if((prevX-x)**2+(prevZ-z)**2<49 && count===prevN && Math.abs(prevAngle-bearing)<.095) return;
        prevAngle=bearing;
        const fx=Math.sin(bearing),fz=-Math.cos(bearing);`);
      text=replace(text,'const close=(matrices[start+12]-x)**2+(matrices[start+14]-z)**2<limits[i];',`
        const dx=matrices[start+12]-x, dz=matrices[start+14]-z;
        const dist=dx*dx+dz*dz;
        if(dist>53*53 && ((dx*fx+dz*fz+30)*fan < Math.abs(dz*fx-dx*fz)))continue;
        const close=dist<limits[i];`);
      text=replace(text,'export function updatePlantRange(props:Map<T.Object3D,number>,x:number,z:number) {',`
        export function updatePlantRange(props:Map<T.Object3D,number>,x:number,z:number,heading:number,halfWidth:number){
          bearing=heading;fan=halfWidth+.46;`);
      return 'import {botanical} from '+modulePath('trees.ts')+';\n'+replace(text,fn,fn+
        "\n  if(!far && kind!=='palm')return botanical(kind,wind);");
    },
    'tile-worker.ts'(text){
      const line='packet.market=bazaarGeometry(layout,ox,oz);';
      text=replace(text,'const rows=(layout.trees??[]).map',`
        const plantings=${JSON.stringify(verge)};
        if(packed && plantings[job.id])layout.trees=(layout.trees??[]).concat(plantings[job.id]);
        const rows=(layout.trees??[]).map`);
      return replace(text,line,`
        if(packed){
          const removed=${JSON.stringify(sites.replaced)};
          for(const key of ['fronts','homes','fences']){
            if(!layout[key])continue;
            const old=new Set(removed[key]);
            layout[key]=layout[key].filter(row=>!old.has(row[6]));
          }
        }
        ${line}`);
    },
    'scene-assets.ts'(text){
      text=replace(text,'root.userData.cityTile = true;',`
        root.userData.cityTile = true;
        root.userData.tileKey=job.id;
        root.userData.fullRes=kind==='lod0';`);
      const line='if (packet.market) mountBazaar(root, packet.market);';
      return 'import {applyRoad} from '+modulePath('road.ts')+';\n'+replace(text,line,`${line}
        if(folder===city && kind==='lod0')applyRoad(root,x,z,packet.batches);`);
    },
    'renderer.ts'(text){
      const line='updatePlantRange(this.props,pose.x,pose.z);';
      const options='for (const tile of this.world.children) {';
      text=replace(text,'private driving = false;', 'private driving = false; private warmRoute = false;');
      text=replace(text,'this.driving = drive;', 'this.driving = drive; this.warmRoute=drive;');
      text=replace(text,options,`
        const proxies=new Set();
        const warming=this.warmRoute;
        this.warmRoute=false;
        for(const tile of this.world.children){
          if(tile.userData.cityTile && !tile.userData.fullRes)proxies.add(tile.userData.tileKey);
        }
        ${options}`);
      text=replace(text,'if(!tile.userData.cityTile) continue;',`
        if(!tile.userData.cityTile) continue;
        if(tile.userData.fullRes && proxies.has(tile.userData.tileKey) && !warming) {
          tile.visible=false;
          continue;
        }`);
      text=replace(text,'shared ? 1280 : 2048','shared ? 1024 : 2048');
      return replace(text,line,'updatePlantRange(this.props,pose.x,pose.z,pose.heading,c.aspect*Math.tan(c.fov*Math.PI/360));\nthis.world.userData.tonpe?.(pose.x,pose.z);');
    },
    'freeroam-mode.ts'(text) {
      const marker='spawn = manifest.spawn;';
      text=replace(text,'view.world.clear();','delete view.world.userData.tonpe;view.world.clear();');
      text=replace(text,'trees: 0, shrubs: 0,','blenderChunks: 0, trees: 0, shrubs: 0,');
      text=replace(text,"if (obj.name==='Bazaar_Fronts') {","if (obj.name.startsWith('Tonpe_')) result.blenderChunks++;if (obj.name==='Bazaar_Fronts') {");
      return replace(text,marker,`${marker}
      if(config.region==='cuttack'){
        const section=await glb(base+'/tonpe/tonpe.glb',signal);
        section.position.set(-5700,0,-1600);
        const parts=[];
        section.traverse(obj=>{
          if(!(obj instanceof Mesh))return;
          obj.receiveShadow=true;
          obj.material.map.anisotropy=4;
          obj.geometry.computeBoundingSphere();
          obj.updateMatrix();
          obj.matrixAutoUpdate=false;
          const bounds=obj.geometry.boundingSphere.clone().applyMatrix4(obj.matrix);
          parts.push([obj,bounds.center.x-5700,bounds.center.z-1600,bounds.radius]);
        });
        if(!parts.length)throw Error('No Blender chunks in model');
        view.world.add(section);
        view.world.userData.tonpe=(x,z)=>{
          for(const [part,cx,cz,r] of parts){
            const d=(x-cx)**2+(z-cz)**2;
            part.visible=d<(r+151)**2;
            part.castShadow=d<(r+52)**2;
          }
        };
      }`);
    },
    'page.tsx'(text){
      text=replace(text,"if (!packed() && 'serviceWorker' in navigator && process.env.NODE_ENV === 'production') {",'if(false) {');
      return replace(text,"region: 'cuttack',",`region: 'cuttack',
        startAt: new URLSearchParams(location.search).has('landmark') ? undefined : 'tonpe0',`);
    }
  };
}
export async function bundle(){
  const scratch=resolve(here,'../.cache-cda/tmp');
  mkdirSync(scratch,{recursive:true});
  Object.assign(process.env,{TMP:scratch,TEMP:scratch,TMPDIR:scratch});
  const {build}=await import('esbuild');
  const plan=JSON.parse(readFileSync(join(source,'src/lib/world/cda-plan.json'),'utf8'));
  assert.equal(plan.revision,sites.revision,'Re-run the survey for the current map');
  const transforms=overrides(), used=new Set();
  const plugin={name:'tonpe-cda',setup(build){
    build.onLoad({filter:/[\\/](tile-streamer\.ts|city-sky\.ts|vegetation\.ts|renderer\.ts|scene-assets\.ts|tile-worker\.ts|freeroam-mode\.ts|page\.tsx)$/},({path})=>{
      if(path.endsWith('renderer.ts')&&!path.includes(sep+'world'+sep))return;
      const key=path.split(sep).at(-1);
      used.add(key);
      return {contents:transforms[key](readFileSync(path,'utf8')),loader:key.endsWith('tsx')?'tsx':'ts'};
    });
  }};
  await build({absWorkingDir:source,bundle:true,platform:'browser',target:'es2022',format:'esm',
    minify:true,legalComments:'eof',plugins:[plugin],external:['3d-tiles-renderer/*'],
    define:{'process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_BASE_PATH':'""',
      'process.env.NEXT_PUBLIC_PORTABLE':'"1"','process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY':'""'},
    entryPoints:{sim:'scripts/site/preview.tsx','tile-worker':'src/lib/world/tile-worker.ts'},
    outdir:join(overlay,'_next/static')});
  assert.equal(used.size,Object.keys(transforms).length);
  console.log('Dr Tonpe Road',sites.homes.length,'homes,',sites.fronts.length,'shops');
}
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css',
  '.wasm':'application/wasm','.json':'application/json','.glb':'model/gltf-binary',
  '.webp':'image/webp','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon',
  '.woff2':'font/woff2','.ogg':'audio/ogg','.wav':'audio/wav'};
export function server(original=false){
  return createServer((req,res)=>{
    let file;
    try {file=getFile(dist,decodeURIComponent(new URL(req.url,'http://localhost').pathname));}catch{}
    if(original && file && file.startsWith(overlay+sep))file=join(dist,file.slice(overlay.length));
    const stat=file && statSync(file,{throwIfNoEntry:false});
    if(!['GET','HEAD'].includes(req.method)||!stat?.isFile?.()){res.writeHead(404);res.end();return;}
    const index=file===join(dist,'world','index.json');
    if(index || file===join(dist,'world','cuttack','world_manifest.json')){
      const data=JSON.parse(readFileSync(file,'utf8'));
      if(index)data.find(c=>c.id==='cuttack').starts.unshift(...sites.pins.map(([name,pose],i)=>({key:'tonpe'+i,name:'Dr Tonpe · '+name,pose})));
      else for(const [i,[,pose]] of sites.pins.entries())(data.landmarks??={})['tonpe'+i]=pose;
      const bytes=Buffer.from(JSON.stringify(data));
      res.writeHead(200,{'Content-Type':'application/json','Content-Length':bytes.length,'Cache-Control':'no-store'});
      res.end(req.method==='HEAD'?undefined:bytes);return;
    }
    res.writeHead(200,{'Content-Type':types[extname(file)]??'application/octet-stream',
      'Content-Length':stat.size,'Cache-Control':'no-store'});
    if(req.method==='HEAD'){res.end();return;}
    createReadStream(file).on('error',()=>res.destroy()).pipe(res);
  });
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(!process.argv.includes('--prebuilt'))await bundle();
  else for(const path of outputs)assert.ok(statSync(join(overlay,path),{throwIfNoEntry:false})?.isFile(),'Missing '+path);
  if(!process.argv.includes('--build')){
    assert.ok(statSync(asset,{throwIfNoEntry:false})?.isFile(),'Missing tonpe/tonpe.glb');
    server().listen(port,'127.0.0.1',()=>console.log('Open http://127.0.0.1:'+port+'/ and choose Start driving. Ctrl+C stops the pilot.'));
  }
}
