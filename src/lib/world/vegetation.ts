// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { hdMap, wind } from './hd-material';

type Kind = 'tree' | 'shrub' | 'palm' | 'canopy' | 'grove';
// Authored by the tile compiler, in tile-local metres. Never move a surveyed
// centre or enlarge its collision-tested crown to introduce visual variety.
type Plant = [number, number, number, number, number, Kind, number, string?, number?];
const models = new Map<string, ReturnType<typeof model>>();

/** Normalized to a unit cylinder centred on the trunk. The crown, secondary
 * limbs and fronds are all inside the compiler's tested footprint. */
function model(kind: Kind, far: boolean) {
  const vertices: number[] = [], colors: number[] = [], uv: number[] = [];
  const bark = new T.Color(0x746452), green = new T.Color(0x508238);
  const shade = new T.Color(0x3e773e), sun = new T.Color(0x739b42);
  const smooth: [number,number,number,number][] = [];
  const p = new T.Vector3(), axis = new T.Vector3(0, 1, 0);
  function vertex(pos: T.Vector3, color: T.Color, value: number, u=.018, v=.982) {
    const r = Math.max(1,Math.hypot(pos.x,pos.z));
    vertices.push(pos.x/r, pos.y, pos.z/r);
    colors.push(color.r * value, color.g * value, color.b * value);
    uv.push(u,v);
  }
  const stem = new T.CylinderGeometry(0.035, 0.066, 1, far || kind === 'grove' ? 4 : 6, 1, true);
  const foliage = new T.IcosahedronGeometry(1, 0);
  const lobe = new T.OctahedronGeometry(1, 0);

  function limb(from: T.Vector3, to: T.Vector3, thickness: number) {
    const direction = to.clone().sub(from);
    const size = direction.length();
    const rotation = new T.Quaternion().setFromUnitVectors(axis, direction.normalize());
    const mid = from.clone().lerp(to, 0.5);
    const points = stem.getAttribute('position');
    for (const i of stem.index!.array) {
      p.fromBufferAttribute(points, i);
      p.set(p.x * thickness, p.y * size, p.z * thickness).applyQuaternion(rotation).add(mid);
      vertex(p, bark, 0.76 + 0.24 * p.y);
    }
  }

  // Low-sided tapered branches. At a fork the terminal shoots taper all the
  // way to a point, freeing triangles for broken edges on the leaf clusters.
  function shoot(from:T.Vector3,to:T.Vector3,base:number,tip=0,sides=3,joined=false) {
    // Successive trunk segments share a horizontal ring through the bend.
    // Otherwise a sliver of sky would show between the two tilted rims.
    const direction=joined ? axis : to.clone().sub(from).normalize();
    const u=new T.Vector3().crossVectors(direction,Math.abs(direction.y)<.9?axis:new T.Vector3(1,0,0)).normalize();
    const v=new T.Vector3().crossVectors(direction,u);
    function emit(i:number,end:boolean) {
      const a=(i%sides)*2*Math.PI/sides, c=Math.cos(a), s=Math.sin(a), r=end?tip:base;
      p.copy(end?to:from).addScaledVector(u,r*c).addScaledVector(v,r*s);
      vertex(p,bark,.81+.24*p.y+.12*c+.08*Math.sin(3*a+.8));
    }
    for(let i=0;i<sides;i++) {
      emit(i,false); emit(i+1,false); emit(i,true);
      if(tip) { emit(i+1,false); emit(i+1,true); emit(i,true); }
    }
  }

  function crown(x: number, y: number, z: number, r: number, h: number, tone: number, small=false) {
    const points = (small ? lobe : foliage).getAttribute('position');
    for (let i = 0; i < points.count; i++) {
      p.fromBufferAttribute(points, i);
      // An uneven shoulder and a displaced peak break the regular silhouette
      // even on distant trees. Repeated vertices get the same deformation.
      const offset=Math.sin(5.1*p.x+8.7*p.z+3.3*p.y+x*9+z*6);
      const variation=tone*(.75+p.y*.26+.24*y+.12*p.x+.09*offset);
      smooth.push([vertices.length/3,p.x,p.y+.18,p.z]);
      p.set(x+r*(p.x*(1+.12*offset)+.13*p.y),
        y+h*(p.y*.95+.12*(1-Math.abs(p.y))*offset),z+r*(p.z*(.96-.11*offset)-.1*p.y));
      vertex(p,green,variation);
    }
  }

  // One alpha-tested draw covers the bark, shaded inner volume and outer
  // sprays. Crossing leaf clusters stay legible from above and curb height.
  function spray(x:number,y:number,z:number,angle:number,w:number,h:number,lean:number,tone:number,
                 tilt=0,crop=.46,leaf=green) {
    const c = Math.cos(angle), s = Math.sin(angle);
    for (const [dx,dy] of [[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]]) {
      const width=w*dx*(1+.12*dy), depth=lean*dy+.15*w*dx*dy;
      p.set(x+c*width-s*depth,y+h*dy+tilt*dx,z+s*width+c*depth);
      vertex(p,leaf,tone+dy*.21+.055*dx,dx<0 ? .005 : .995,dy<0 ? crop : .005);
    }
  }

  if (!far && (kind==='canopy'||kind==='tree')) {
    // High street crowns have a clear understory for traffic. Including wind,
    // only the narrow trunk occupies the first 46% of their surveyed height.
    const high=kind==='canopy', forkY=high ? .607 : .305;
    const foot=new T.Vector3(0,-.04,0), bend=new T.Vector3(.036,forkY*.45,-.023);
    const fork=new T.Vector3(-.056,forkY,.016);
    shoot(foot,bend,.077,.052,5,true);
    shoot(bend,fork,.052,.037,5,true);
    if(!high) for(let i=0;i<5;i++) {
      const a=i*2.39996;
      shoot(bend,new T.Vector3(.21*Math.cos(a),-.017,.21*Math.sin(a)),.043);
    }
    // Broader spreading limbs on overhanging trees, more open upright sprays
    // on smaller street trees. Each cluster grows around a pair of twigs.
    crown(.035,high ? .707 : .752,-.065,high ? .39 : .35,.118,.74);
    const tiers=[0,.087,.032,.126,.056,.024,.1];
    for(let i=0;i<(high ? 5 : 7);i++) {
      const a=2.39996*i+.15*Math.sin(i*6.9), c=Math.cos(a), s=Math.sin(a);
      const tier=tiers[i];
      const y=(high ? .65 : .535)+tier, d=(high ? .61 : .495)-tier*1.28;
      const x=c*d, z=s*d, tangent=a+Math.PI/2;
      // Side branches emerge at staggered points along the bent shaft.
      const start=high ? bend.clone().lerp(fork,.685+.076*i) : fork;
      const elbow=new T.Vector3(x*.54+s*.084,(y+start.y)*.5+.031*Math.sin(a),z*.54-c*.084);
      shoot(start,elbow,.033,.022);
      shoot(elbow,new T.Vector3(x*1.27,y+.032,z*1.27),.024);
      shoot(elbow,new T.Vector3(x*.89-s*.25,y+.098,z*.89+c*.25),.018);
      // Four overlapping leaf sprays replace the visible smooth outer lobes.
      // One runs roughly horizontal to close the canopy from a car below.
      spray(x*.93,y+.017,z*.93,tangent+.22,.4,.03,.304,1.46,.018,.328,shade);
      spray(x*1.22,y+.058,z*1.22,tangent-.51,.302,.109,-.146,1.56,.034,.362);
      spray(x*.74-s*.19,y+.105,z*.74+c*.19,a+1.01,.33,.09,.148,1.44,-.017,.354,sun);
      spray(x*.48+s*.21,y+.097,z*.48-c*.21,a+.12,.366,.093,.135,1.57,.021,.376);
      // The lower fans trail downwards, the two flank clusters fan sideways
      // and lighter shoots cant skyward. Crop away the bare stem in dense
      // patches so the driver sees overlapping leaves from underneath.
      spray(x*1.19,y-.021,z*1.19,tangent,.382,-.114,-.15,1.46,.028,.37,shade);
      spray(x*1.15-s*.19,y+.008,z*1.15+c*.19,a+.68,.338,.13,-.126,1.36,-.038,.43);
      spray(x*1.07+s*.23,y+.027,z*1.07-c*.23,a+2.07,.364,.127,.114,1.49,.036,.41);
      spray(x*.87,y+.077,z*.87,tangent-.21,.385,.105,-.216,1.46,-.022,.355);
      const top=(high ? .801 : .746)+tier*.68;
      spray(x*.64,top,z*.64,a-.76,.395,.09,-.19,1.34,.019,.34,sun);
      spray(x*.37,top+.021,z*.37,a+.47,.373,.078,.204,1.61,-.011,.36);
      if(!high) {
        spray(x*1.22,y-.014,z*1.22,tangent+.79,.245,-.147,-.04,1.46,-.025,.44);
        spray(x*.35,.816+tier*.32,z*.35,a,.32,.117,.14,1.34,.021,.413,sun);
      }
    }
  } else if (kind==='canopy') {
    limb(new T.Vector3(0,-.045,0),new T.Vector3(0,.73,0),.92);
    crown(0,.741,0,1,.254,1);
  } else if (kind === 'grove') {
    // Dense stands share a compact prototype. A shaded solid core keeps
    // the silhouette when individual leaves disappear from the mip chain.
    limb(new T.Vector3(0,-.045,0),new T.Vector3(0,.68,0),.91);
    crown(.03,.69,-.05,.78,.298,.83);
    for (let i=0;i<6;i++) {
      const a = i*2.39996, x = .48*Math.cos(a), z = .48*Math.sin(a);
      const y = .534+(i%3)*.052;
      // The understory shares the checked footprint of the woodland tree.
      if (i===1||i===4) shoot(new T.Vector3(0,.31,0),new T.Vector3(x,y+.054,z),.042);
      spray(x,y,z,a+1.54,.53,.194,.205,1.34,.036,.381,shade);
      spray(x*.77,y+.168,z*.77,a+.74,.49,.166,-.22,1.48,-.024,.397,i%2 ? sun : green);
      const h = .049 + (i%3)*.031;
      spray(x*.91,h-.017,z*.91,a+1.45,.465,h,.12,.91+i*.085);
      if (i===1 || i===4) spray(x*.61,.064,z*.61,a+.02,.47,.088,-.105,1.44);
    }
  } else if (kind === 'palm') {
    const foot = new T.Vector3(0,-.035,0), bud = new T.Vector3(0,.853,0);
    const bend = new T.Vector3(-.116,.43,.051);
    if (far) limb(foot,bud,.74);
    else { shoot(foot,bend,.077,.055,6,true); shoot(bend,bud,.055,.041,6,true); }
    if (far) {
      // Five closed, arching frond bundles preserve the broken skyline
      // against the sky without a leaf texture on the distant material.
      for(let i=0;i<5;i++) {
        const angle=i*2*Math.PI/5, x=Math.cos(angle), z=Math.sin(angle);
        const tip=new T.Vector3(.94*x,.73-.055*(i%3),.94*z);
        const left=new T.Vector3(.42*x-.26*z,.982-.039*(i%3),.42*z+.26*x);
        const right=new T.Vector3(.51*x+.24*z,.947-.043*(i%2),.51*z-.24*x);
        for(const q of [bud,left,right, left,tip,right, bud,tip,left, bud,right,tip]) {
          vertex(q,q===tip ? shade : green,q===bud ? .93 : 1.26);
        }
      }
    } else for (let i = 0; i < 14; ++i) {
      const angle = i * 2.39996, x = Math.cos(angle), z = Math.sin(angle);
      const height = .103 - i*.004, drop = i*.016-.029;
      const length=.754+i*.018;
      // Solid midribs keep the fronds connected even when distant leaflets
      // average down to partial coverage in the streamed texture's mipmaps.
      if(i%2===0) {
        const arch=bud.y+height-drop*.5;
        const left=new T.Vector3(.5*length*x-.145*z,arch,.5*length*z+.145*x);
        const right=new T.Vector3(.5*length*x+.145*z,arch-.014,.5*length*z-.145*x);
        const tip=new T.Vector3(length*x,bud.y-drop,length*z);
        for(const q of [bud,left,right,left,tip,right]) vertex(q,green,q===bud ? .89 : 1.32);
      }
      if(i<3) spray(0,.867,0,angle,.312,.108,.11,1.53,.017,.35,sun);
      for (let j=0; j<3; ++j) {
        for (const [sign,k] of [[-1,0],[1,0],[1,1],[-1,0],[1,1],[-1,1]]) {
          const t = (j+k)/3;
          const distance = t*length;
          const bow = Math.sin(t*Math.PI);
          const offset = sign*(.077+.251*bow)+.076*t*t*Math.sin(angle*2);
          const arch = bud.y+height*bow-drop*t+.033*bow*sign*Math.sin(angle+t);
          p.set(x*distance-z*offset,arch,z*distance+x*offset);
          vertex(p,i<3 ? sun : i<9 ? green : shade,1.65-i*.016+.17*bow,sign<0 ? .11 : .89,.533+t*.43);
        }
      }
    }
  } else {
    const shrub = kind === 'shrub';
    if (!shrub) limb(new T.Vector3(0, -0.05, 0), new T.Vector3(0, 0.67, 0), 1);
    if (far) crown(0, shrub ? 0.46 : 0.66, 0, 1, shrub ? 0.5 : 0.34, 1);
    else {
      // Staggered lobes form a dark solid core beneath the leaf cards.
      crown(.06,.46,-.03,.57,.38,.67);
      const n = 3;
      for (let i = 0; i < n; i++) {
        const a = i * 2 * Math.PI/n;
        const offset = i%2 ? .37 : .49;
        const x = Math.cos(a)*offset, z = Math.sin(a)*offset;
        const y = .31+(i%3)*.05;
        crown(x,y,z,.82-offset,.3,.72+.04*i);
        for (let j=0; j<4; ++j) {
          const phase = a*2.43+j*1.51;
          spray(x+.17*Math.cos(phase), y+.085*Math.sin(phase), z+.17*Math.sin(phase),
            phase,.38,.31,.18*Math.sin(phase),1.03+.11*j);
        }
        spray(x*.69,.65,z*.69,a,.39,.33,.16,1.37,0,.4,sun);
        spray(x*.81,.48,z*.81,a+1.1,.46,.27,-.27,1.34);
      }
    }
  }
  stem.dispose();
  foliage.dispose();
  lobe.dispose();
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  if (!far) geometry.setAttribute('uv', new T.Float32BufferAttribute(uv,2));
  geometry.computeVertexNormals();
  // Smooth only foliage volumes. Bark ridges and the leaf fans retain their
  // own face normals. No per-frame or per-instance geometry updates.
  const normal=geometry.getAttribute('normal');
  for (const [index,x,y,z] of smooth) {
    p.set(x,y,z).normalize();
    normal.setXYZ(index,p.x,p.y,p.z);
  }
  const material = new T.MeshStandardMaterial({
    roughness: .91, vertexColors: true, side: far ? T.FrontSide : T.DoubleSide,
  });
  material.name = 'Foliage_' + kind;
  let depth: T.MeshDepthMaterial | undefined;
  if (!far) {
    material.map = hdMap('leaves',material);
    material.alphaTest = kind==='palm' ? .28 : kind==='canopy' ? .36 : .43;
    material.shadowSide = T.DoubleSide;
    depth = new T.MeshDepthMaterial({
      depthPacking:T.RGBADepthPacking, side:T.DoubleSide, map:material.map, alphaTest:material.alphaTest,
    });
    wind(material);
    wind(depth);
  }
  return { geometry, material, depth, users: 0 };
}

// Hash only for ordering and tint. Quality changes expose a stable subset
// across the entire polygon, rather than clear-cutting one side of the tile.
function rank(plant: Plant) {
  let n = plant[6] >>> 0;
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function instances(kind: Kind, plants: Plant[], far: boolean) {
  const key = kind + (far ? '_far' : '_near');
  let source = models.get(key);
  if (!source) {
    source = model(kind, far);
    models.set(key, source);
  }
  source.users++;
  const mesh = new T.InstancedMesh(source.geometry, source.material, plants.length);
  mesh.customDepthMaterial = source.depth;
  mesh.name = 'Vegetation_' + key;
  mesh.userData.vegetationKind = kind;
  mesh.userData.vegetationCount = plants.length;
  mesh.userData.pinnedCount = plants.filter(row => row[8]).length;
  mesh.castShadow = !far;
  mesh.receiveShadow = true;
  plants.sort((a,b) => ((b[8] ?? 0) - (a[8] ?? 0)) || (rank(a) - rank(b)));
  const matrix = new T.Matrix4(), scale = new T.Vector3(), tint = new T.Color();
  for (let i = 0; i < plants.length; ++i) {
    const plant = plants[i];
    const [x,y,z,height,radius] = plant;
    const phase = rank(plant);
    // Broad banyan canopy or narrower upright neem. Retain the compiler's
    // exact trunk centre, intended height and conservative crown radius.
    const canopy = kind==='tree' && plant[7] !== 'wc10' && !plant[8] && phase<.41 ? radius*.74 : radius;
    // Rotate slightly elliptical crowns independently. Both axes remain
    // inside the measured setback. Near and far batches share this profile.
    const depth = canopy * (.84 + .16 * ((phase * 47) % 1));
    matrix.makeRotationY(phase * 2 * Math.PI).scale(scale.set(canopy,height,depth)).setPosition(x,y,z);
    mesh.setMatrixAt(i, matrix);
    const hue = (phase * 171) % 1, exposure = .88 + ((phase * 73) % 1) * .4;
    tint.setRGB(.70 + .53 * hue, 1.05 - .07 * hue, 1.23 - .48 * hue).multiplyScalar(exposure);
    mesh.setColorAt(i, tint);
  }
  // Compute once at full density. A later increase in .count must never leave
  // the new plants out of the mesh's frustum bounds.
  mesh.computeBoundingSphere();
  function release() {
    mesh.removeEventListener('dispose', release);
    if (source && --source.users === 0) {
      models.delete(key);
      source.geometry.dispose();
      source.depth?.dispose();
      source.material.dispose();
    }
  }
  mesh.addEventListener('dispose', release);
  return mesh;
}

// The 500 m tiles are too large to use their boundary as the sole LOD switch.
// Keep one pair of shared prototypes per species. Repack the density-ranked
// prefix only after moving a few metres, with a staggered transition radius.
type Refresh = (x:number,z:number,count:number)=>void;
const updates = new WeakMap<T.Object3D,Refresh>();
function rangeBatches(root:T.Object3D, kind:Kind, plants:Plant[], near:T.InstancedMesh) {
  const far = instances(kind==='grove'?'tree':kind,plants,true);
  far.userData.rangeProxy=true;
  far.count=0;
  far.visible=false;
  root.add(far);
  const matrices=near.instanceMatrix.array.slice(), colours=near.instanceColor!.array.slice();
  const limits=Float32Array.from(plants,p=>(134+rank(p)*56)**2);
  let prevX=Infinity,prevZ=Infinity,prevN=-1;
  updates.set(near,(x,z,count)=>{
    x-=root.position.x;
    z-=root.position.z;
    if((prevX-x)**2+(prevZ-z)**2<64 && count===prevN) return;
    prevX=x; prevZ=z; prevN=count;
    near.count=far.count=0;
    for(let i=0;i<count;i++) {
      const start=i*16;
      const close=(matrices[start+12]-x)**2+(matrices[start+14]-z)**2<limits[i];
      const target=close?near:far;
      const j=target.count++;
      for(let k=0;k<16;k++) target.instanceMatrix.array[j*16+k]=matrices[start+k];
      for(let k=0;k<3;k++) target.instanceColor!.array[3*j+k]=colours[3*i+k];
    }
    for(const mesh of [near,far]) {
      mesh.visible=mesh.count>0;
      if(mesh.visible) {
        mesh.instanceMatrix.needsUpdate=true;
        mesh.instanceColor!.needsUpdate=true;
      }
    }
  });
}

export function updatePlantRange(props:Map<T.Object3D,number>,x:number,z:number) {
  for(const prop of props.keys()) {
    const update=updates.get(prop);
    if(update) update(x,z,prop.userData.activePlants ?? prop.userData.vegetationCount);
  }
}

export function plantVegetation(root: T.Object3D, far: boolean, range=false) {
  const rows: Plant[] | undefined = root.userData.vegetation;
  if (!rows?.length) return;
  const batches = new Map<Kind, Plant[]>();
  for (const row of rows) {
    const kind = row[5] === 'shrub' || row[5] === 'palm' || row[5] === 'canopy' ? row[5] :
      !far && row[7] === 'wc10' ? 'grove' : 'tree';
    const batch = batches.get(kind) ?? [];
    batch.push(row);
    batches.set(kind, batch);
  }
  for (const [kind, plants] of batches) {
    const batch=instances(kind, plants, far);
    root.add(batch);
    if (range && !far && plants.length>=12) rangeBatches(root,kind,plants,batch);
  }
  // Keep the compact GPU attributes only once this tile is ready to render.
  delete root.userData.vegetation;
}
