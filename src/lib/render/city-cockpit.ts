// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';

type Point = [number, number, number];

/** Static scale and labels. Only the two needles move, with no per-frame
 * texture uploads. The scales are in thousands of RPM and km/h. */
function instruments(gt: boolean) {
  const panel = new T.Group();
  const face = document.createElement('canvas');
  face.width = 768;
  face.height = 320;
  const ctx = face.getContext('2d')!;
  ctx.fillStyle = '#070b0e';
  ctx.fillRect(0, 0, face.width, face.height);
  const start = Math.PI * .78, sweep = Math.PI * 1.44, metrePerPixel = .000313;
  const maxRpm = gt ? 9000 : 8000, maxSpeed = gt ? 320 : 220;
  function dial(x: number, numbers: number, step: number, label: string) {
    ctx.save();
    ctx.translate(x, 160);
    ctx.strokeStyle = '#495562';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, 148, 0, Math.PI*2);
    ctx.stroke();
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    for (let i = 0; i <= numbers*4; i++) {
      const angle = start + sweep * i / (numbers*4);
      const c = Math.cos(angle), s = Math.sin(angle);
      ctx.strokeStyle = ctx.fillStyle = step === 1 && i >= (numbers-1)*4 ? '#fa4929' : '#d6eee9';
      ctx.lineWidth = i%4 ? 2 : 5;
      ctx.beginPath();
      ctx.moveTo(c*137,s*137);
      const r = i%4 ? 129 : 117;
      ctx.lineTo(c*r,s*r);
      ctx.stroke();
      if (!(i%4)) {
        ctx.font = 'bold 24px sans-serif';
        ctx.fillText(String(i/4*step), c*95, s*95);
      }
    }
    ctx.fillStyle = '#9eaebc';
    ctx.font = 'bold 19px sans-serif';
    ctx.fillText(label, 0, 63);
    ctx.restore();
    const needle = new T.Mesh(new T.BoxGeometry(.04,.002,.001).translate(.017,0,0),
      new T.MeshBasicMaterial({ color: gt ? 0x4afccc : 0xff4728 }));
    needle.position.set((x-384)*metrePerPixel,0,.002);
    panel.add(needle);
    return (fraction: number) => {
      needle.rotation.z = -(start + sweep * T.MathUtils.clamp(fraction,0,1));
    };
  }
  const rpmNeedle = dial(208,maxRpm/1000,1,'RPM × 1000');
  const speedNeedle = dial(560,maxSpeed/(gt ? 40 : 20),gt ? 40 : 20,'km/h');
  const map = new T.CanvasTexture(face);
  map.colorSpace = T.SRGBColorSpace;
  panel.add(new T.Mesh(new T.PlaneGeometry(768*metrePerPixel,320*metrePerPixel), new T.MeshBasicMaterial({map})));
  return {panel, update(rpm: number, speed: number) {
    rpmNeedle(rpm/maxRpm);
    speedNeedle(speed/maxSpeed);
  }};
}

/** Interior trim for the two original IndoLibre GLBs. Their exterior shells
 * have outward-only pillars and an opaque painted shelf across the cabin.
 * Filter that shelf in cockpit view only. No changes to the wheel pivots,
 * the exterior index, the collision mesh or the worker. */
export function cityCockpit(model: T.Group, gt: boolean) {
  const root = model.getObjectByName('CAR'), steer = model.getObjectByName('STEER');
  const body = model.getObjectByName('IL_Carpaint');
  if (!root || !steer || !(body instanceof T.Mesh) || typeof document === 'undefined') return;
  const trim = new T.Group();
  trim.name = 'Cabin trim';
  trim.visible = false;
  root.add(trim);
  const eye = root.userData.cameras.cockpit.pos[1];
  const belt = gt ? .784 : .925, roof = gt ? 1.231 : 1.51;
  const width = gt ? 1.024 : .851, bottom = width*.89, top = width*.635;
  const front = gt ? .894 : .96, brow = gt ? .055 : .239;
  const shell = (body.geometry as T.BufferGeometry).clone();
  const p = shell.getAttribute('position');
  const visible: number[] = [];
  const index = shell.getIndex();
  for (let i=0; i<(index?.count ?? p.count); i+=3) {
    const tri = [0,1,2].map(n => index?.getX(i+n) ?? i+n);
    if (tri.every(v => p.getZ(v) < .67 && Math.abs(p.getY(v)-belt)<.036 && Math.abs(p.getX(v))<=bottom+.001)) continue;
    visible.push(...tri);
  }
  shell.setIndex(visible);
  const hood = new T.Mesh(shell,body.material);
  hood.castShadow = true;
  trim.add(hood);

  const positions: number[] = [], colors: number[] = [];
  function quad(tint: number, a: Point, b: Point, c: Point, d: Point) {
    const color = new T.Color(tint);
    for (const point of [a,b,c,a,c,d]) {
      positions.push(...point);
      colors.push(color.r,color.g,color.b);
    }
  }
  const dark = 0x151a20, grey = 0x343c46, accent = gt ? 0x28acaa : 0x8b9399;
  // Headliner, windshield surround, door caps and a rolled dashboard.
  quad(dark,[-top,roof,-.6],[top,roof,-.6],[top,roof,brow],[-top,roof,brow]);
  for (const s of [-1,1]) {
    const x = s*bottom, u = s*top;
    quad(grey,[x,belt,front],[u,roof,brow],[u,roof,brow-.08],[x,belt,front-.08]);
    quad(dark,[x,belt,front],[u,roof,brow],[u*.9,roof,brow],[x*.93,belt,front]);
    quad(dark,[x,belt,-.65],[x,belt,front],[x*.92,belt+.035,front],[x*.92,belt+.035,-.65]);
    quad(grey,[x*.92,belt+.035,-.65],[x*.92,belt+.035,front],[x*.86,belt-.32,front],[x*.86,belt-.32,-.65]);
  }
  function strip(color: number, y: number, z: number, y2: number, z2: number) {
    quad(color,[-bottom,y,z],[bottom,y,z],[bottom,y2,z2],[-bottom,y2,z2]);
  }
  strip(dark,belt+.034,front,belt+.068,.43);
  strip(grey,belt+.068,.43,belt+.018,.267);
  strip(accent,belt+.018,.267,belt+.012,.265);
  strip(dark,belt+.012,.265,belt-.38,.265);
  const x = steer.position.x, cy = eye-.15;
  const high = cy+.061;
  for (const s of [-1,1]) {
    quad(grey,[x+s*.16,belt,.29],[x+s*.135,high,.31],[x+s*.135,high,.409],[x+s*.16,belt+.063,.52]);
    quad(dark,[x+s*.16,belt,.29],[x+s*.135,high,.31],[x,high,.31],[x,belt,.29]);
  }
  quad(grey,[x-.135,high,.31],[x+.135,high,.31],[x+.135,high,.409],[x-.135,high,.409]);
  const lining = new T.BufferGeometry();
  lining.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  lining.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  lining.computeVertexNormals();
  trim.add(new T.Mesh(lining,new T.MeshStandardMaterial({side:T.DoubleSide,vertexColors:true,roughness:.82})));
  const gauges = instruments(gt);
  gauges.panel.position.set(x,cy,.281);
  gauges.panel.rotation.set(.16,Math.PI,0);
  trim.add(gauges.panel);

  // Same 306 mm rim as the source, tilted toward the driver. Copy the
  // already animated steering angle, including the different rack ratios.
  const column = new T.Group(), wheel = new T.Group();
  column.position.set(x, eye-.183, steer.position.z);
  column.rotation.x = .23;
  column.add(wheel);
  trim.add(column);
  const rubber = new T.MeshStandardMaterial({color:0x24292f,roughness:.76});
  const metal = new T.MeshStandardMaterial({color:accent,metalness:.42,roughness:.38});
  wheel.add(new T.Mesh(new T.TorusGeometry(.137,.016,10,60),rubber));
  wheel.add(new T.Mesh(new T.TorusGeometry(.137,.0167,10,4,.09).rotateZ(Math.PI/2-.045),metal));
  const hub = new T.Mesh(new T.CylinderGeometry(.05,.054,.04,12).rotateX(Math.PI/2),rubber);
  wheel.add(hub);
  for (const angle of [0,Math.PI,-Math.PI/2]) {
    const spoke = new T.Mesh(new T.BoxGeometry(.103,.027,.015).translate(.082,0,0),metal);
    spoke.rotation.z = angle;
    wheel.add(spoke);
  }
  return (active: boolean, rpm = 0, speed = 0) => {
    trim.visible = active;
    body.visible = steer.visible = !active;
    if (active) {
      wheel.quaternion.copy(steer.quaternion);
      gauges.update(rpm,speed);
    }
  };
}
