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
export const port = 4206;
const pilot=resolve(here,'../tonpe-km');
const routes=()=>JSON.parse(readFileSync(join(here,'routes.json'),'utf8').replace(/^\uFEFF/,''));
const sites=JSON.parse(readFileSync(join(pilot,'sites.json'),'utf8'));
const modulePath=name=>JSON.stringify(join(['road.ts','trees.ts'].includes(name)?pilot:here,'src',name));
const asset = join(pilot,'assets/tonpe.glb');
const outputs = new Set(['/_next/static/geometry.js','/_next/static/sim.js','/_next/static/sim.css','/_next/static/tile-worker.js']);
export function getFile(root,pathname) {
  if(/^\/cda\/(?:index\.json|(?:atlas|paving|horizon)\.webp|cells\/[a-zA-Z0-9_-]+\.bin)$/.test(pathname))return join(here,'assets',pathname.slice(5));
  if(['/tonpe/tonpe.glb','/tonpe/road.webp','/tonpe/botany.webp','/tonpe/shade.webp','/tonpe/soil.webp'].includes(pathname))return join(pilot,'assets',pathname.slice(7));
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
  for(const row of [...JSON.parse(readFileSync(join(pilot,'assets/verge.json'),'utf8')),...JSON.parse(readFileSync(join(here,'assets/verges.json'),'utf8'))]){
    const tile='tile_'+Math.floor(row[0]/500)+'_'+Math.floor(row[2]/500);
    (verge[tile]??=[]).push(row);
  }
  return {
    'tile-streamer.ts'(text){
      // Reserve the union of the normal 3x3 collision neighbourhoods along
      // the route. Avoid a burst of worker registration on each tile seam.
      const marker='radius = Math.max(1, Math.floor(radius));';
      text=replace(text,marker,`${marker}
        // Fog hides the third ring at street height. Keep every collision
        // neighbour, and keep high detail right up to the tile boundaries.
        if(!m.synthetic && m.roadGraphSha256===${JSON.stringify(sites.revision)}
          && p.x<-2700 && p.x>-11000 && p.z<-320 && p.z>-3700)radius=Math.min(radius,2);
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
        const onTonpe=((x===-11||x===-12)&&(z===-3||z===-4) || x===-13 && z===-4);
        // Compile the extra canopy and road materials before entering the
        // adjacent 150 m detail ring from the east or west.
        const pinned=onTonpe && (corridor ||
          (m.roadGraphSha256===${JSON.stringify(sites.revision)} && distance<=252));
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
      return 'import {distant} from '+modulePath('distant.ts')+';\nimport {botanical} from '+modulePath('trees.ts')+';\n'+replace(text,fn,fn+
        "\n  if(far && kind!=='palm')return distant(kind);\n  if(!far && kind!=='palm')return botanical(kind,wind);");
    },
    // Keep mapped public places. Omit only the old procedural brand lettering
    // inside the same polygon as the Blender pass, including boundary tiles.
    'storefronts.ts'(text){
      const outline=readFileSync(join(source,'scripts/world/cda_layout.py'),'utf8')
        .match(/^AREA = Polygon\((\[[\s\S]+?\])\)/m)[1];
      const area=JSON.parse(outline.replaceAll('(','[').replaceAll(')',']'));
      const draw='ctx.fillText(text,a+192,b+32,356);';
      return `const outlineCda=${JSON.stringify(area)};
        function withinCda(x:number,z:number) {
          let inside=false;
          for(let i=0,j=outlineCda.length-1;i<outlineCda.length;j=i++){
            const [a,b]=outlineCda[i],[c,d]=outlineCda[j];
            if((b>z)!==(d>z) && x<(c-a)*(z-b)/(d-b)+a)inside=!inside;
          }
          return inside;
        }\n`+replace(text,draw,'if(!withinCda(x,z))'+draw);
    },
    'tile-worker.ts'(text){
      const decode='const packet = await decodeTile(job, bytes);';
      text='import {correctStreets} from '+modulePath('streets.ts')+';\n'+replace(text,decode,
        decode+"\n    if(job.kind==='lod0' && 'batches' in packet)correctStreets(job.id,revision,packet.batches);");
      const line='packet.market=bazaarGeometry(layout,ox,oz);';
      text=replace(text,'const rows=(layout.trees??[]).map',`
        const plantings=${JSON.stringify(verge)};
        if(packed && plantings[job.id])layout.trees=(layout.trees??[]).concat(plantings[job.id]);
        const rows=(layout.trees??[]).map`);
      return replace(text,line,`
        if(packed){
          const removed=${JSON.stringify(sites.replaced)};
          layout.fronts=[];layout.homes=[];
          for(const key of ['fences']){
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
      return 'import {applyPaving} from '+modulePath('paving.ts')+';\nimport {applyRoad} from '+modulePath('road.ts')+';\n'+replace(text,line,`${line}
        if(folder===city && kind==='lod0'){applyRoad(root,x,z,packet.batches);applyPaving(root,x,z,packet.batches);}`);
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
      return replace(text,line,'updatePlantRange(this.props,pose.x,pose.z,pose.heading,c.aspect*Math.tan(c.fov*Math.PI/360));\nthis.world.userData.tonpe?.(pose.x,pose.z);\nthis.world.userData.cda?.(pose.x,pose.z);');
    },
    'freeroam-mode.ts'(text) {
      const where='if (config.google && !manifest.synthetic) {';
      text='import {attachCda,attachTonpe} from '+modulePath('cells.ts')+';\n'+replace(text,where,
        "if(config.region==='cuttack')await Promise.all([attachCda(view.world,spawn,signal,manifest.roadGraphSha256,view.renderer),attachTonpe(view.world,spawn,signal,glb)]);\n"+where);
      text=replace(text,'view.world.clear();','delete view.world.userData.tonpe;view.world.clear();');
      text=replace(text,'trees: 0, shrubs: 0,','cdaMeshes: 0, blenderChunks: 0, trees: 0, shrubs: 0,');
      text=replace(text,"if (obj.name==='Bazaar_Fronts') {","if (obj.name.startsWith('Tonpe_')) result.blenderChunks++;\n        if ((obj.name.startsWith('CDA_Blender_') || obj.name.startsWith('Tonpe_')) && frustum.intersectsObject(obj))result.cdaMeshes++;if (obj.name==='Bazaar_Fronts') {");
      return text;
    },
    'facade-relief.ts'(text){
      // Break up repeated balcony rails, particularly on long compounds.
      text=replace(text,'float family = ilPaint.a;',`
        float family = ilPaint.a;
        float flank=fract(seed*.3721+floor(room.x*.5)*.671);
        family=clamp(family+.19*(flank-.5),.02,.98);`);
      text=replace(text,'if (family < .51) {','if (family < .51 && flank<.22 && choice.y>.35) {');
      text=replace(text,'float age = .25+.74*fract(seed*.217);', 'float age = .49+.65*fract(seed*.217);');
      return replace(text,'paint = mix(paint,face,resolve);',`
        float chalk=smoothstep(.65,.95,glossRoughness);
        float oxide=clamp((face.r-face.b)*3.8,0.,1.)*step(face.g,face.r*.55);
        float wash=oxide*chalk*step(.21,fract(.173*seed));
        vec3 lime=vec3(.77,.73,.67)*ilPaint.rgb*(.53+.78*face.r);
        face=mix(face,lime,.84*wash);
        face*=1.-chalk*.115*(1.-rain);
        paint = mix(paint,face,resolve);`);
    },
    'page.tsx'(text){
      text=replace(text,"if (!packed() && 'serviceWorker' in navigator && process.env.NODE_ENV === 'production') {",'if(false) {');
      return replace(text,"region: 'cuttack',",`region: 'cuttack',
        startAt: new URLSearchParams(location.search).has('landmark') ? undefined : 'cda06',`);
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
    build.onLoad({filter:/[\\/](storefronts\.ts|facade-relief\.ts|tile-streamer\.ts|city-sky\.ts|vegetation\.ts|renderer\.ts|scene-assets\.ts|tile-worker\.ts|freeroam-mode\.ts|page\.tsx)$/},({path})=>{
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
    entryPoints:{geometry:join(here,'src/decode.ts'),sim:'scripts/site/preview.tsx','tile-worker':'src/lib/world/tile-worker.ts'},
    outdir:join(overlay,'_next/static')});
  assert.equal(used.size,Object.keys(transforms).length);
  console.log('CDA + Dr Tonpe',JSON.parse(readFileSync(join(here,'assets/index.json'))).stats);
}
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css',
  '.wasm':'application/wasm','.bin':'application/octet-stream','.zip':'application/zip','.json':'application/json','.glb':'model/gltf-binary',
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
      if(index){
        const target=data.find(c=>c.id==='cuttack'), pins=routes().map(({key,name,spawn:pose})=>({key,name,pose}));
        target.starts=pins.concat(target.starts.filter(s=>!pins.some(p=>p.key===s.key)));
      }else for(const {key,spawn} of routes())data.landmarks[key]=spawn;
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
  if(process.argv.includes('--prebuilt')){
    for(const file of [...outputs].map(p=>join(overlay,p)).concat(join(dist,'index.html'),join(here,'assets/index.json'))){
      assert.ok(statSync(file,{throwIfNoEntry:false})?.isFile(),'Missing '+file+' — prepare the CDA release first');
    }
  }else await bundle();
  if(!process.argv.includes('--build')){
    assert.ok(statSync(asset,{throwIfNoEntry:false})?.isFile(),'Missing tonpe/tonpe.glb');
    server().listen(port,'127.0.0.1',()=>console.log('Open http://127.0.0.1:'+port+'/ and choose Start driving. Ctrl+C stops the CDA server.'));
  }
}
