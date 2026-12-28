// SPDX-License-Identifier: AGPL-3.0-or-later
// Original, deterministic tileable surfaces. Run node scripts/world/surface_maps.mjs.
// Albedo is sRGB. In the linear NRE textures, RG encode the tangent normal XY,
// B stores roughness, and alpha on facades selects warm lit panes at night.
import sharp from 'sharp';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const folder = 'public/surface/cuttack';
await mkdir(folder, { recursive: true });
const clamp = (v, high = 1) => Math.max(0, Math.min(high, v));
const tau = 2 * Math.PI;
let state = 920367;
const random = () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296);
const fract = (x) => x - Math.floor(x);
function field(w, h) {
  const a = Float32Array.from({ length: w * h }, () => random() - 0.5);
  return (u, v) => {
    const x = fract(u) * w, y = fract(v) * h;
    const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j;
    const s = f*f*(3-2*f), t = g*g*(3-2*g);
    const m = j*w, n = ((j+1)%h)*w;
    const next = (i+1)%w;
    return (a[m+i]*(1-s) + a[m+next]*s)*(1-t) + (a[n+i]*(1-s) + a[n+next]*s)*t;
  };
}
const macro = field(7, 5), grain = field(85, 77), long = field(13, 41);
const fine = field(218, 239), streak = field(128, 5), flecks = field(128, 148);

async function encode(name, tex, quality) {
  const bytes = await tex.webp({ quality, smartSubsample: true, effort: 5, alphaQuality: 100 }).toBuffer();
  await writeFile(join(folder, name + '.webp'), bytes);
  console.log(name, bytes.length);
}
async function material(kind, width, height, scale, paint, facade = false) {
  const count = width * height, albedo = Buffer.alloc(count * 3), channels = facade ? 4 : 3;
  const nre = Buffer.alloc(count * channels), elevations = new Float32Array(count);
  for (let y = 0, k = 0; y < height; ++y) for (let x = 0; x < width; ++x, ++k) {
    const u = (x + .5) / width, v = (y + .5) / height;
    const [r,g,b,z,rough,light=0] = paint(u,v,random()-.5);
    albedo[k*3] = clamp(r,255);
    albedo[k*3+1] = clamp(g,255);
    albedo[k*3+2] = clamp(b,255);
    elevations[k] = z;
    nre[k*channels+2] = 255*clamp(rough);
    // Encoders discard RGB where alpha is zero. Keep dark masonry at 128.
    if (facade) nre[k*channels+3] = 128+127*light;
  }
  // Wrapped central differences keep both edges continuous under mip filtering.
  for (let y = 0, k = 0; y < height; ++y) for (let x = 0; x < width; ++x, ++k) {
    const dx = (elevations[k+(x ? -1 : width-1)] - elevations[k+(x === width-1 ? 1-width : 1)])*scale;
    const dy = (elevations[k+(y ? -width : count-width)] - elevations[k+(y === height-1 ? width-count : width)])*scale;
    const inv = 127.5/Math.hypot(dx,dy,1);
    nre[k*channels] = 128 + dx*inv;
    nre[k*channels+1] = 128 + dy*inv;
  }
  const image = (data, channels) => sharp(data,{raw:{width,height,channels}});
  if (kind !== 'water') await encode(kind+'-albedo',image(albedo,3),facade ? 86 : 80);
  await encode(kind+'-nre',image(nre,channels),facade ? 92 : 85);
}

await material('asphalt',512,1024,.68,(u,v,noise) => {
  const path = (Math.abs(u-.5+.019*macro(u,v))-.233)/.066;
  const rubber = Math.exp(-path*path);
  const chips = flecks(u,v), pebble = fine(u,v);
  const a = 92 + noise*42 + chips*31 + pebble*23 + macro(u,v)*16 + streak(u,v)*9
    - rubber*21 + (noise > .445 ? 21 : 0);
  return [a-4,a,a+4,(pebble*.48 + noise*.36 + chips*.22)*(1-.36*rubber),.84-.17*rubber+.12*chips+.085*noise];
});
await material('gravel',512,512,1.12,(u,v,noise) => {
  const stone = grain(u,v), edge = clamp(3.4*(.26+stone)), speck = fine(u,v);
  const p = 128+edge*38+stone*73+28*speck+26*noise+18*macro(u,v);
  return [p+13,p+1,p-19,.45*edge+.25*stone+.23*noise+.27*speck,.9-.07*edge+noise*.14];
});
await material('concrete',512,512,.8,(u,v,noise) => {
  const edge = Math.min(fract(2*u),1-fract(2*u),fract(2*v),1-fract(2*v));
  const joint = clamp((.012-edge)/.006);
  const pores = Math.max(0, fine(u,v)-.27)*137;
  const grey = 184+macro(u,v)*20+grain(u,v)*17+noise*17-joint*49-pores;
  return [grey+5,grey,grey-9,-joint*.35-pores*.014+noise*.13,.77+noise*.08+joint*.1];
});
await material('sand',512,512,.83,(u,v,noise) => {
  const ridge = Math.sin(tau*(v*34+u*6+macro(u,v)))*.27;
  const p = 174+17*noise+15*grain(u,v)+23*macro(u,v)+ridge*14;
  return [p+33,p+4,p-39,ridge*.62+noise*.18,.9+.08*noise];
});
await material('grass',512,512,1.1,(u,v,noise) => {
  const dry = clamp(.28+macro(u,v)+.38*long(u,v));
  const tuft = grain(u,v), blades = fine(u,v);
  const p = 119+noise*27+tuft*36+blades*37+long(u,v)*26;
  return [p-26+dry*90,p+21+dry*8,p*.47+dry*23,.29*tuft+.38*blades+.21*noise,.91+noise*.055];
});
await material('water',512,512,1.06,(u,v) => {
  const swell = Math.sin(tau*(3*u+13*v+macro(u,v))) + Math.cos(tau*(u*9-v*5+long(u,v)));
  return [0,0,0,.32*swell+.42*long(u,v)+.26*grain(u,v)+.095*fine(u,v),.185+.067*long(u,v)];
});

// One UV repeat corresponds to four window bays and four storeys. Windows are
// recessed relative to lintels and sun shades. Trim, grills and lower sills
// remain opaque even on emissive panes.
function facade(style) {
  const brick = style==='brick', flats = style==='balcony';
  const windows = Array.from({length:16}, () => ({shade:random(),light:random(),curtain:random()}));
  const clay = field(61,146);
  return (u,v,noise) => {
    const x = fract(u*4), y = fract(v*4), dx = Math.abs(x-.5);
    const bay = windows[Math.floor(v*4)*4+Math.floor(u*4)];
    const width = flats ? .316 : brick ? .224 : .24;
    const rain = (1-clamp((y-.65)*3.1))*streak(u,v);
    const shade = noise*10+rain*16+grain(u,v)*9 + macro(u,v)*21;
    let r=222+shade, g=211+shade, b=185+shade, h=.14*noise+.09*grain(u,v), rough=.86, e=0;
    if (brick) {
      const row = Math.floor(148*v);
      const tx = fract(u*62 + .5*(row%2)), ty = fract(148*v);
      const line = tx < .067 || ty < .14;
      const value = clay(u,v)*44+shade;
      r= (line?169:162)+value; g=(line?116:76)+value; b=(line?93:50)+value;
      h+=line ? -.31 : .03;
    } else if (flats) {
      r=206+shade; g=218+shade; b=217+shade;
      if (dx>.419) { r-=67; g-=53; b-=48; h+=.63; }
    }
    function paint(rgb,height,smooth=.76,emission=0) {
      r=rgb[0]; g=rgb[1]; b=rgb[2]; h=height; rough=smooth; e=emission;
    }
    if (y<.041 || y>.96) paint([196+shade,189+shade,171+shade], .36);
    if (y>.04 && y<.063) paint([143,132,116],-.15);
    if (dx<width+.057 && y>.183 && y<.755) paint([233+shade,222+shade,202+shade],.63);
    if (dx<width+.021 && y>.208 && y<.726) paint([81,78,68],-.2,.65);
    if (dx<width && y>.222 && y<.709) {
      const sky = 26+bay.shade*36 + (1-y)*37;
      const blind = x>.5 && bay.curtain>.65;
      const light = bay.light>.5 && !blind ? .92 : 0;
      paint(blind ? [130,124,108] : [sky*.54,sky*.85,sky+12],-.62,blind ? .47 : .145,light);
      if (dx<.011 || Math.abs(y-.36)<.009 || (brick && Math.abs(dx-.115)<.006))
        paint([58,54,47],-.18,.5);
    }
    if (dx<width+.082 && y>.146 && y<.205) paint([206+shade,196+shade,170+shade],1.8);
    if (dx<width+.055 && y>.205 && y<.289) {
      const shadow = .67+.33*(y-.205)/.084;
      r*=shadow;g*=shadow;b*=shadow;
    }
    if (flats && dx<.408) {
      if (y>.54 && y<.786 && (y<.566 || fract(x*16)<.149)) paint([57,65,64],1.8,.44);
      if (y>.772 && y<.871) paint([224+shade,220+shade,209+shade],2.4);
      if (y>.871 && y<.923) paint([117,124,118],.12);
    } else if (dx<width+.075 && y>.732 && y<.777) paint([186+shade,172+shade,151+shade],1);
    return [r,g,b,h,rough,e];
  };
}
for (const style of ['plaster','brick','balcony']) await material(style,1024,1024,.91,facade(style),true);

// The lower-left corner is an opaque texel for untextured bark and inner
// crown vertices. Lower half holds a single pinnate palm frond.
let shapes = '<rect y="492" height="20" width="20" fill="white"/>';
function leaf(x,y,length,width,angle,shade) {
  shapes += '<path fill="rgb('+shade+','+shade+','+shade+')" transform="translate('+x+' '+y+') rotate('+angle+')" d="M0 0 Q'+width+' -'+length*.55+' 0 -'+length+' Q-'+width+' -'+length*.35+' 0 0"/>';
}
for (let i=0;i<32;++i) {
  const twist = (random()-.5)*2.64;
  const x = 250+Math.sin(twist)*151, y = 211-Math.cos(twist)*108+random()*34;
  shapes += '<path stroke="#b5b5b5" stroke-width="3" d="M256 247 Q256 203 '+x+' '+y+'"/>';
  for (let j=0;j<19;++j) {
    const a = random()*tau, rad = random()*59;
    leaf(x+Math.cos(a)*rad,y+Math.sin(a)*rad*.64,24+random()*40,14+random()*29,
      twist*57+(random()-.5)*194, Math.floor(157+random()*98));
  }
}
shapes += '<path stroke="#cccccc" stroke-width="5" d="M256 259 L256 500"/>';
for(let i=0;i<40;i++) {
  const t=i/40;
  for (const side of [-1,1]) {
    const x=256+side*(165+random()*44)*Math.sin(Math.PI*t)**.72;
    const y=259+t*234, tail=y+Math.min(38+random()*44,510-y);
    shapes += '<path fill="'+(i%3 ? '#eeeeee':'#bcbcbc')+'" d="M256 '+y+' Q'+x+' '+y+' '+x+' '+tail+' Q'+x+' '+(y+11)+' 256 '+(y+7)+'"/>';
  }
}
await encode('leaves',sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">'+shapes+'</svg>')),86);
