// SPDX-License-Identifier: AGPL-3.0-or-later
// Original open-air market dressing. Site coordinates are supplied by the
// pavement clearance pass. Everything below is local to that reserved strip.


export interface MarketSite {
  x: number; z: number; y: number; nx: number; nz: number;
  width: number; seed: number; district: 'buxi' | 'choudhury' | 'cda' | 'lane';
}

const paint = [0x126c72, 0xbe3726, 0x285794, 0x198759, 0xe1a32d, 0x963651];
const cotton = [0xfaba35, 0x118f89, 0xe04d38, 0x306ca2, 0xb33d6a, 0x63a135];
const tyre = 0x1c2026, ink = 0x2b3036, chrome = 0xb0bcc0, steel = 0x656e74;
const teak = 0x996336, cane = 0xc68d51, ivory = 0xf3e7cb, brass = 0xe4ac50;
const circle = (n: number) => Array.from({length:n}, (_,i) => {
  const a = i * Math.PI * 2 / n;
  return [Math.cos(a), Math.sin(a)];
});
const rings = [4, 6, 8, 10, 12].reduce<Record<number, number[][]>>((r,n) => {
  r[n] = circle(n);
  return r;
}, {});

type Point = [number, number, number];
type Kind = 'scooter' | 'cart' | 'tea' | 'produce' | 'cloth';
type Origin = { x:number; y:number; z:number };
export interface MarketBuffers {
  positions: Float32Array;
  colors: Uint8Array;
  indices: Uint16Array | Uint32Array;
  counts: Record<Kind, number>;
}

// sRGB to linear vertex colour. Keep the worker independent of Three's
// colour-management state and quantize only after applying the local shade.
const linear = Float32Array.from({length:256}, (_,i) =>
  255 * (i <= 10 ? i / 3294.6 : ((i/255 + .055) / 1.055) ** 2.4));

/** x runs along the kerb, y up from pavement, z out towards the road.
 * Mirror complete models, never individual street-facing details. */
class MarketBatch {
  readonly positions: number[] = [];
  readonly colors: number[] = [];
  readonly indices: number[] = [];
  private state = 0;

  private random() {
    let n = this.state = (this.state + 0x6d2b79f5) | 0;
    n = Math.imul(n ^ (n >>> 15), n | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  }
  private pick(list: number[]) { return list[Math.floor(this.random() * list.length)]; }

  private vertex(x: number, y: number, z: number, tint: number, light = 1) {
    const at = this.positions.length / 3;
    this.positions.push(x,y,z);
    this.colors.push(Math.round(linear[tint>>16]*light),
      Math.round(linear[(tint>>8)&255]*light), Math.round(linear[tint&255]*light));
    return at;
  }

  private quad(a: number, b: number, c: number, d: number) {
    this.indices.push(a,b,c, a,c,d);
  }

  private face(a: Point, b: Point, c: Point, d: Point, tint: number) {
    const i = this.vertex(...a,tint,.83);
    this.vertex(...b,tint,.83);
    this.vertex(...c,tint);
    this.vertex(...d,tint);
    this.quad(i,i+1,i+2,i+3);
  }

  /** Cap exposed undersides so elevated parts also cast complete shadows. */
  private box(x: number, y: number, z: number, w: number, h: number, depth: number,
              color: number, top = 1, shift = 0, bottom = false) {
    const a = this.positions.length / 3;
    for (const high of [false,true]) {
      const half = (high ? top : 1) * .5;
      const mid = high ? x + shift : x, level = high ? y+h : y;
      const shade = high ? 1 : .73;
      this.vertex(mid-w*half,level,z-depth*half,color,shade);
      this.vertex(mid+w*half,level,z-depth*half,color,shade);
      this.vertex(mid+w*half,level,z+depth*half,color,shade);
      this.vertex(mid-w*half,level,z+depth*half,color,shade);
    }
    for (let i = 0; i < 4; i++) {
      const j = (i+1)%4;
      this.quad(a+i,a+j,a+j+4,a+i+4);
    }
    this.quad(a+4,a+5,a+6,a+7);
    if (bottom) this.quad(a+3,a+2,a+1,a);
  }

  /** Convex side profile in the vertical plane with thickness along z. */
  private profile(path: [number,number][], z: number, half: number, color: number) {
    const a = this.positions.length / 3, n = path.length;
    for (const side of [-1,1]) {
      const k = this.positions.length / 3;
      for (const [x,y] of path) this.vertex(x,y,z+side*half,color,side < 0 ? .72 : 1);
      for (let i=2;i<n;i++) this.indices.push(k,k+i-1,k+i);
    }
    for (let i=0;i<n;i++) {
      const j=(i+1)%n;
      this.quad(a+i,a+j,a+n+j,a+n+i);
    }
  }

  private tub(x:number,y:number,z:number,r:number,top:number,h:number,tint:number,n=8) {
    const start = this.positions.length/3;
    for (const [u,v] of rings[n]) {
      this.vertex(x+r*u,y,z+r*v,tint,.59);
      this.vertex(x+top*u,y+h,z+top*v,tint);
    }
    for (let i=0; i<n; i++) {
      const a=start+2*i,b=start+2*((i+1)%n);
      this.quad(a,b,b+1,a+1);
      if (i>=2) this.indices.push(start+1,a-1,a+1);
    }
  }

  private wheel(x:number,z:number,r:number,wire=false) {
    const n = wire ? 10 : 12, t = wire ? .022 : .057;
    const rim = r*(wire ? .88 : .64), base = this.positions.length/3;
    for (const [u,v] of rings[n]) {
      this.vertex(x+r*u,r+r*v,z-t,tyre);
      this.vertex(x+r*u,r+r*v,z+t,tyre);
      this.vertex(x+rim*u,r+rim*v,z+t,tyre);
    }
    for (let i=0;i<n;i++) {
      const a=base+3*i,b=base+3*((i+1)%n);
      this.quad(a,b,b+1,a+1);
      this.quad(a+1,b+1,b+2,a+2);
      if (!wire && i>=2) this.indices.push(base,a-3,a);
    }
    if (wire) {
      for (const [u,v] of rings[10].slice(0,5)) {
        const dx = r*u, dy = r*v;
        this.face([x-dx,r-dy,z], [x+dx,r+dy,z],
          [x+dx-.018*v,r+dy+.018*u,z], [x-dx-.018*v,r-dy+.018*u,z], chrome);
      }
      this.box(x,r-.045,z,.09,.09,.12,steel);
    } else {
      for (const size of [1.06,.38]) {
        const a = this.positions.length/3;
        for (const [u,v] of rings[10])
          this.vertex(x+rim*size*u,r+rim*size*v,z+t + (size > 1 ? -.005 : .004),
            size > 1 ? chrome : ink, .79+.2*v);
        for (let i=2;i<10;i++) this.indices.push(a,a+i-1,a+i);
      }
    }
  }

  private scooter() {
    // Charcoal metallic paint stays distinct from rubber in deep shop shade.
    const color = this.pick([0xf3f3ec,0x355f96,0xc73a2e,0x46515d,0x4d525e,0xe6e9e5,0x51494d,0xb8c0c4]);
    const seat = this.pick([0x352f35,0x533f3b,0x373e46]);
    this.wheel(-.56,0,.231);
    this.wheel(.57,0,.231);
    // Engine, step-through floor, pressed rear body and pillion seat.
    this.box(-.33,.17,0,.4,.23,.29,ink,.86,0,true);
    this.box(.04,.227,0,.69,.089,.366,color,.96,0,true);
    this.box(.065,.315,0,.55,.022,.337,ink);
    this.profile([[-.807,.607],[-.658,.455],[-.208,.357],[-.093,.621],[-.157,.723],[-.732,.737]],0,.187,color);
    this.profile([[-.771,.732],[-.143,.70],[-.085,.775],[-.25,.813],[-.62,.85],[-.74,.832]],0,.176,seat);
    this.face([-.655,.55,.19],[-.267,.474,.19],[-.394,.522,.19],[-.699,.588,.19],chrome);
    this.profile([[-.826,.628],[-.75,.602],[-.756,.72],[-.82,.72]],0,.152,0xe02418);
    this.box(-.806,.46,0,.017,.11,.18,ivory,1,.029);
    this.box(-.552,.211,.183,.391,.089,.101,steel,.88,-.04,true);
    this.box(-.72,.218,.183,.062,.079,.11,ink);
    // Front fork, curved mudguard, leg shield and headlamp nacelle.
    this.box(.568,.222,.099,.045,.414,.044,chrome,1,-.109);
    this.profile([[.318,.455],[.434,.515],[.638,.531],[.771,.466],[.537,.464]],0,.098,color);
    this.profile([[.264,.31],[.344,.25],[.505,.628],[.475,.889],[.351,.851]],0,.184,color);
    this.face([.415,.54,.188],[.48,.651,.188],[.446,.807,.188],[.406,.791,.188],ink);
    this.box(.412,.835,0,.079,.141,.14,ink,1,-.034);
    this.box(.384,.934,0,.172,.145,.337,color,.89,.018,true);
    this.box(.477,.955,0,.028,.084,.209,ivory,.88);
    this.box(.358,.975,0,.043,.043,.656,ink,1,0,true);
    for (const s of [-1,1]) {
      this.box(.386,1.009,.22*s,.016,.19,.013,chrome,1,-.062);
      this.box(.301,1.157,.235*s,.092,.069,.055,ink,.79,-.008,true);
      const z=.235*s+.029;
      this.face([.266,1.169,z],[.328,1.169,z],[.324,1.212,z],[.271,1.212,z],0xaec6cd);
    }
    this.box(-.084,0,.088,.027,.254,.03,ink,1,.058);
    if(this.random()<.35) {
      // Tied delivery bundle.
      this.box(-.569,.834,0,.312,.212,.37,0xab7a48,.945);
      this.box(-.532,.826,0,.025,.227,.381,0xe8c489);
    } else {
      this.box(-.755,.785,0,.098,.03,.39,chrome);
    }
  }

  private umbrella() {
    const a = this.pick(cotton), b = this.random()<.6 ? ivory : this.pick([0xf8c331,0xec5932,0x179296]);
    const height = 2.08 + this.random()*.19;
    this.box(0,.71,-.029,.042,height-.389,.042,steel);
    const n=10, radius=.769, skew=(this.random()-.5)*.23;
    for (let i=0; i<n; i++) {
      const tint = i%2 ? a : b;
      const [u,v] = rings[n][i], [p,q] = rings[n][(i+1)%n];
      const x=u*radius, z=v*radius, x2=p*radius, z2=q*radius;
      const top=this.vertex(0,height+.327,0,tint);
      this.vertex(x*.57,height+.193+skew*x*.57,z*.57,tint,.95);
      this.vertex(x2*.57,height+.193+skew*x2*.57,z2*.57,tint,.95);
      this.indices.push(top,top+1,top+2);
      this.vertex(x,height+skew*x,z,tint,.84);
      this.vertex(x2,height+skew*x2,z2,tint,.84);
      this.quad(top+1,top+2,top+4,top+3);
      this.vertex(x,height-.076+skew*x,z,tint,.72);
      this.vertex(x2,height-.076+skew*x2,z2,tint,.72);
      this.quad(top+3,top+4,top+6,top+5);
      this.vertex((x+x2)/2,height-.126+skew*(x+x2)/2,(z+z2)/2,tint,.66);
      this.indices.push(top+5,top+6,top+7);
    }
    this.tub(0,height+.303,0,.04,.029,.093,ink,6);
  }

  // Faceted fruit, marigolds and chillies. A darker lower edge gives
  // separate silhouettes even when many are heaped in a single tray.
  private fruit(x:number,y:number,z:number,r:number,tint:number,tall=false) {
    const a = this.vertex(x,y+(tall ? 2.1 : 1.35)*r,z,tint);
    for (const [u,v] of rings[4]) this.vertex(x+u*r,y,z+v*r,tint,.57+this.random()*.25);
    for (let i=0;i<4;i++) this.indices.push(a,a+1+i,a+1+(i+1)%4);
  }

  private tray(x:number,y:number,z:number,r:number,tint:number,stack=0) {
    for (let i=0; i<=stack; i++) {
      this.tub(x,y,z,r*.7,r,.108,i%2 ? cane : 0xac713a, i===stack ? 8 : 6);
      if (i!==stack) y+=.059;
    }
    this.tub(x,y+.1,z,r*1.018,r*.98,.033,0xe4b567);
    this.tub(x,y+.125,z,r*.925,r*.62,.055,tint);
    for (const [u,v] of rings[8]) this.fruit(x+u*r*.635,y+.141,z+v*r*.635,r*.326,tint);
    this.fruit(x,y+.168,z,r*.471,tint,true);
  }

  private crate(x:number,y:number,z:number,c:number,load?:number) {
    this.box(x,y,z,.543,.253,.386,c,.972);
    for (const h of [.038,.218]) this.box(x,y+h,z,.558,.033,.4,c);
    this.face([x-.095,y+.151,z+.195],[x+.095,y+.151,z+.195],
      [x+.095,y+.198,z+.195],[x-.095,y+.198,z+.195],ink);
    for (let j=-3;j<=3;j++){
      const u=x+j*.062;
      this.face([u-.015,y+.086,z+.194],[u+.015,y+.086,z+.194],
        [u+.015,y+.133,z+.194],[u-.015,y+.133,z+.194],0x384049);
    }
    if(load) {
      for (const d of [-.08,.08]) for(let i=-1;i<=1;i++)
        this.fruit(x+i*.142, y+.247,z+d,.113,load,this.random()>.65);
    }
  }

  private cart() {
    const c = this.pick(paint);
    this.wheel(-.136,.382,.326,true);
    this.wheel(-.136,-.382,.326,true);
    this.box(-.136,.283,0,.066,.075,.842,steel);
    this.box(.552,0,0,.068,.698,.064,teak,1,-.086);
    for(const s of [-1,1]) this.box(.674,.623,s*.28,.548,.062,.052,teak);
    this.box(-.068,.676,0,1.531,.104,.931,c,1,0,true);
    this.box(-.068,.778,0,1.573,.052,.948,cane);
    this.face([-.82,.737,.469],[.685,.737,.469],[.685,.755,.469],[-.82,.755,.469],brass);
    this.box(-.218,.526,0,1.037,.066,.109,steel);
    this.box(-.505,.591,0,.067,.112,.109,teak);
    for (const x of [-.574,-.068,.439]) {
      const tint = this.pick([0xe24021,0xf59322,0x6b9d37,0xf9bc1e,0x703560,0xb1c148]);
      this.box(x,.826,0,.474,.1,.795,this.random() < .5 ? teak : c);
      for (let i=-1;i<=1;i++) for (let j=-1;j<=1;j++) {
        this.fruit(x+.14*i,.919,j*.213,.104,tint,true);
      }
      this.fruit(x,.994,.109,.122,tint);
    }
    if (this.random()<.78) this.umbrella();
    else this.crate(-.55,0,.484,0x225d9b,0xe0621c);
  }

  private stool(x:number,z:number) {
    const c = this.pick([0xc43c2b,0x05757a,0x346099,0xe27827]);
    for(const u of [-1,1]) for(const v of [-1,1])
      this.box(x+.139*u,0,z+.132*v,.053,.361,.054,c,.85,-.029*u);
    this.box(x,.352,z,.356,.048,.327,c,.92,0,true);
    this.box(x,.115,z,.27,.031,.038,c);
  }

  private tea() {
    const c = this.pick(paint), roof = this.pick(cotton);
    const x = -.15;
    this.box(x,0,0,1.266,.819,.701,c,.96);
    this.box(x,.782,0,1.365,.084,.823,teak);
    this.box(x,.526,.344,1.202,.039,.026,ivory);
    this.stool(.727,.274);
    for (const u of [-.72,.42]) this.box(u,.806,-.28,.047,1.385,.051,steel);
    this.face([-.9,2.236,-.661],[.63,2.236,-.661],[.63,2.032,.594],[-.9,2.032,.594],roof);
    for(let i=0;i<9;i++){
      const a=-.9+.17*i;
      const tint=i%2 ? roof : ivory;
      this.face([a,1.904,.594],[a+.17,1.904,.594],[a+.17,2.032,.594],[a,2.032,.594],tint);
    }
    // Aluminium samovar, lidded black handle and an angled brass spout.
    this.tub(-.506,.86,.023,.198,.165,.113,ink);
    this.tub(-.506,.973,.023,.168,.204,.282,chrome);
    this.tub(-.506,1.255,.023,.211,.077,.059,steel);
    this.box(-.505,1.307,.023,.078,.047,.042,ink);
    this.box(-.351,1.035,.075,.07,.139,.074,brass,.68,.143);
    // Glass-fronted snack case with two trays of fried food.
    this.box(.174,.869,-.108,.542,.506,.414,0x49666c);
    for (const y of [.9,1.115]) {
      this.box(.174,y,.142,.545,.033,.192,chrome);
      for (let i=0;i<4;i++) this.fruit(-.019+i*.131,y+.03,.171,.074,0xe79d32,true);
    }
    for (const u of [-.093,.443]) this.box(u,.881,.234,.025,.491,.024,chrome);
    this.box(.174,1.356,.067,.584,.049,.456,chrome);
    this.face([-.094,.938,.248],[-.026,.938,.248],[.192,1.344,.248],[.124,1.344,.248],0x80abb1);
    for (let i=0;i<3;i++) this.tub(-.527+i*.114,.864,.314,.036,.048,.102,0xc78251,6);
  }

  private produce(narrow: boolean) {
    const col = this.pick([0xef9212,0xe4ab19,0xb82817,0xe35325]);
    this.tray(narrow ? 0 : -.413,0,.155,.315,col,2+Math.floor(this.random()*3));
    if(narrow) {
      this.tray(0,0,-.422,.246,0xd54521,1);
      return;
    }
    this.crate(.314,0,-.145,0x295da6);
    this.crate(.314,.253,-.145,0xed6c22,0x91ac31);
    this.tray(.319,0,.323,.252,0xc52317);
    this.stool(-.468,-.453);
  }

  private cloth() {
    // Low kerbside cloth table with folded lengths and woven borders.
    const tint = this.pick(paint);
    this.box(0,0,-.156,1.48,.437,.696,tint);
    this.box(0,.437,-.156,1.538,.05,.736,cane);
    for (let j=-1;j<=1;j++) {
      const height = 3+Math.floor(this.random()*4);
      for (let i=0;i<height;i++){
        const x = j*.47+(this.random()-.5)*.038;
        const y = .487+i*.065;
        this.box(x,y,-.161,.44,.065,.496,this.pick(cotton));
        this.face([x+.108,y,.091],[x+.154,y,.091],[x+.154,y+.063,.091],[x+.108,y+.063,.091],ivory);
      }
    }
    this.stool(.528,.39);
    this.tray(-.415,0,.473,.249,this.pick([0xefa317,0xde3c12]),1);
  }

  add(site: MarketSite, origin: Origin): Kind {
    const { width, x, y, z, nx, nz, district } = site;
    this.state = site.seed | 0;
    const first = this.positions.length;
    const p = this.random();
    const scooterRate = district === 'lane' ? 1 : district === 'cda' ? .733 : district === 'buxi' ? .66 : .535;
    let kind: Kind;
    if (width < 1.57) {
      kind = 'produce';
      this.produce(width < 1.51);
    } else if (p < scooterRate) {
      kind = 'scooter';
      this.scooter();
    } else if (p < scooterRate+.116) {
      kind = 'cart';
      this.cart();
    } else if (p < scooterRate+.191) {
      kind = 'tea';
      this.tea();
    } else if (p < (district === 'buxi' ? .947 : .792)) {
      kind = 'cloth';
      this.cloth();
    } else {
      kind = 'produce';
      this.produce(false);
    }
    const mirror = this.random() < .5 ? -1 : 1;
    const turn = (this.random()-.5)*(kind === 'scooter' ? .438 : .114);
    const s = Math.sin(turn), c = Math.cos(turn);
    let halfWidth = 0, depth = 0;
    // Fit the complete rotated silhouette, including parasols, delivery
    // bundles and mirrors, without clipping the pavement or entering traffic.
    const v = this.positions;
    for (let i = first; i<v.length; i+=3) {
      const a=v[i]*mirror, d=v[i+2];
      v[i]=a*c-d*s;
      v[i+2]=d*c+a*s;
      halfWidth=Math.max(halfWidth, Math.abs(v[i]));
      depth=Math.max(depth, Math.abs(v[i+2]));
    }
    const scale = Math.min(1, (width*.5-.018)/halfWidth, .807/depth);
    const offset = (this.random()-.5)*Math.min(.475, 1.75*(.807-depth*scale));
    for (let i=first; i<v.length; i+=3) {
      const a=v[i]*scale, d=v[i+2]*scale+offset;
      v[i]=x-origin.x + a*nz + d*nx;
      v[i+1]=y-origin.y + v[i+1]*scale;
      v[i+2]=z-origin.z - a*nx + d*nz;
    }
    return kind;
  }
}

/** Build transferable, tile-local buffers during decode. */
export function buildMarketProps(sites: MarketSite[], origin: Origin): MarketBuffers {
  const batch = new MarketBatch();
  const counts: Record<Kind, number> = { scooter:0, cart:0, tea:0, produce:0, cloth:0 };
  for (const site of sites) {
    if (!(site.width >= .4) || ![site.x,site.y,site.z,site.nx,site.nz,site.width,site.seed].every(Number.isFinite)
      || Math.abs(site.nx*site.nx+site.nz*site.nz-1) > .01) continue;
    counts[batch.add(site, origin)]++;
  }
  const Index = batch.positions.length/3 > 65535 ? Uint32Array : Uint16Array;
  return { positions: new Float32Array(batch.positions), colors: new Uint8Array(batch.colors),
    indices: new Index(batch.indices), counts };
}
