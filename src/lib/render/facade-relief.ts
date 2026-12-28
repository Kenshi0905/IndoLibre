// SPDX-License-Identifier: AGPL-3.0-or-later
/** Near walls only. One coordinate unit is one bay × one storey, measured
 * down from the eaves. Keep all relief in the existing colour, normal and
 * night channels so the wall stays a single opaque draw. */
export const facadeRelief = /* glsl */ `
  varying vec3 ilAddress;

  float ilBand(float offset, float halfWidth, float pixel) {
    return clamp(.5 + (halfWidth - abs(offset)) / pixel, 0., 1.);
  }

  // Subpixel ironwork converges to its average coverage instead of flashing.
  float ilBars(float phase, float coverage, float footprint) {
    float bars = ilBand(fract(phase)-.5, .5*coverage, footprint);
    return mix(bars, coverage, smoothstep(.22, .55, footprint));
  }

  // Interpolate two scales of long vertical runoff. Unlike the wall grain
  // in the atlas, the rivulets do not repeat every four bays.
  float ilRunoff(float u, float seed, float pixel) {
    vec2 t = u * vec2(9., 41.) + seed;
    vec2 n = floor(t);
    vec2 a = fract(n * vec2(.3531,.7137));
    vec2 b = fract((n + 1.) * vec2(.3531,.7137));
    vec2 streak = mix(fract(a*(a+17.83)), fract(b*(b+17.83)), smoothstep(0.,1.,fract(t)));
    return mix(streak.x, streak.y, .43*(1.-smoothstep(.007,.023,pixel)));
  }

  void ilFinishWall(inout vec3 paint, inout vec4 nre, inout float glossRoughness,
                    inout float metal, inout vec3 emission) {
    // Derivatives are taken before wrapping coordinates or branching.
    vec2 px = max(fwidth(ilAddress.xy), vec2(.0001));
    float pixel = max(px.x, px.y);
    float resolve = (1.-smoothstep(.034,.087,pixel)) * min(1.,2.*ilDetail);
    if (resolve <= 0.) return;

    vec2 room = floor(ilAddress.xy);
    vec2 bay = fract(ilAddress.xy);
    float x = bay.x-.5, y = bay.y;
    float edge = abs(x);
    float seed = floor(ilAddress.z+.5);
    // Stable per room across tile cuts and floating-origin changes.
    vec3 hash = fract(vec3(room, seed)*vec3(.1031,.1137,.0973));
    hash += dot(hash,hash.yzx+19.19);
    vec3 choice = fract((hash.xxy+hash.yzz)*hash.zyx);
    float family = ilPaint.a;
    float glass = 1.-smoothstep(.21,.38,glossRoughness);
    float plaster = smoothstep(.54,.74,glossRoughness);
    float cover = 0.;
    vec3 face = paint;
    vec3 enamel = mix(vec3(.052,.059,.063),vec3(.012,.099,.066),step(.68,family));
    vec3 stone = mix(vec3(.74,.66,.52),vec3(.85,.49,.19),step(.79,family));
    float fine = ilDetail * (1.-smoothstep(.014,.043,pixel));

    // Recess the glass visually under the drip cap. The original mullions,
    // specular response and individual illuminated panes remain in register.
    vec3 tint = mix(vec3(.52,.72,.91),vec3(.47,.83,.73),choice.z);
    face *= mix(vec3(1.),tint*(.55+.62*smoothstep(.22,.47,y)),glass);
    if (choice.x > .61) {
      float blind = choice.x > .84 ? ilBand(x-.19,.19,px.x) :
        ilBand(y,.31+.26*choice.z,px.y);
      float slats = ilBars(y*30.,.26,px.y*30.);
      vec3 cloth = mix(vec3(.39,.27,.14),vec3(.04,.28,.23),step(.52,choice.y));
      cover = glass*blind;
      face = mix(face,cloth*(1.-.39*slats*fine),cover);
    }

    float belt = ilBand(y-.024,.037,px.y);
    float pier = ilBand(.5-edge,.048+.054*family,px.x);
    vec3 trim = family < .45 ? vec3(.44,.56,.55) : vec3(1.18,1.12,1.04);
    face *= mix(vec3(1.),trim,plaster*max(belt,pier*step(.29,family)));

    if (family > .68) {
      // Lime or saffron arcades. A half ellipse meets straight jambs at
      // the impost. Recess the reveal, then pick out its two stepped rims.
      vec2 a = vec2(x,min(0.,y-.395)*1.26);
      float radius = length(a);
      float span = ilBand(y-.428,.351,px.y);
      float surround = span*ilBand(radius-.35,.047,pixel);
      float rim = ilBand(radius-.378,.009,pixel)+ilBand(radius-.321,.008,pixel);
      float reveal = (1.-smoothstep(.224,.306,radius))*span;
      // Fill the square corners of the atlas lintel outside the arch.
      float spandrel = ilBand(x,.402,px.x)*ilBand(y-.17,.061,px.y)*smoothstep(.365,.383,radius);
      face = mix(face,stone*ilPaint.rgb*.72,spandrel);
      face *= 1.-.52*reveal;
      face = mix(face,stone*(.78+.36*rim),surround);
      cover = max(cover,surround);
      nre.xy = mix(nre.xy,vec2(.5),resolve*max(spandrel,surround));
      nre.xy += resolve * span * a * (.56*ilBand(radius-.31,.009,pixel)
                                      - .53*ilBand(radius-.39,.01,pixel));
    } else if (choice.x < .12) {
      // A closed masonry bay with a high ventilator breaks up long strips
      // of repeated glazing. Erase both the glass normal and its night mask.
      float infill = ilBand(x,.412,px.x)*ilBand(y-.51,.388,px.y);
      float vent = ilBand(x,.209,px.x)*ilBand(y-.306,.059,px.y);
      float louvre = ilBars(y*29.,.34,px.y*29.);
      vec3 plastered = vec3(.61,.56,.48)*ilPaint.rgb*(.79+.21*choice.y);
      face = mix(face,mix(plastered,vec3(.029+.13*louvre),vent),infill);
      cover = infill;
      nre.xy = mix(nre.xy,vec2(.5),resolve*infill);
    } else {
      // Concrete chhajja with a lit lip, dark soffit and short cast shadow.
      float lintel = ilBand(y-.173,.033,px.y)*ilBand(x,.365,px.x);
      float lip = ilBand(y-.153,.008,px.y);
      float soffit = ilBand(y-.199,.008,px.y);
      face *= 1.-.39*ilBand(x-.016,.352,px.x)*ilBand(y-.235,.034,px.y+.039);
      face = mix(face,stone*(.82+.32*lip-.46*soffit),lintel);
      nre.y += resolve*lintel*(soffit-lip)*.24;
    }

    if (family > .68 || (family > .32 && family < .51)) {
      // Cast iron balustrades alternate with pierced cement jali panels.
      float rail = ilBand(y-.554,.017,px.y);
      float slab = ilBand(y-.817,.046,px.y);
      float panel = ilBand(y-.665,.109,px.y);
      float bars = ilBars(x*16.+.425,.18,px.x*16.);
      vec3 material = enamel;
      if (family < .51) {
        vec2 diamond = abs(fract(vec2(x*10.,(y-.566)*10.))-.5);
        float lattice = 1.-ilBand(diamond.x+diamond.y,.48,pixel*10.);
        bars = mix(lattice,.54,smoothstep(.022,.053,pixel));
        material = stone*.72;
      } else {
        // Flared castings below the handrail, narrow through the middle.
        bars = max(bars,ilBars(x*16.+.425,.44,px.x*16.)*ilBand(y-.612,.026,px.y));
      }
      float width = ilBand(x,.411,px.x);
      float guard = width*max(max(rail,slab),panel*bars);
      face *= 1.-.36*width*ilBand(y-.887,.03,px.y+.035);
      face = mix(face,mix(material,stone*.83,slab),guard);
      cover = max(cover,guard);
    } else if (family < .24 && fine > 0. && choice.x >= .12) {
      float grille = max(ilBars(x*14.,.15,px.x*14.),ilBars(y*8.,.094,px.y*8.));
      float iron = grille*glass*fine;
      face = mix(face,enamel,iron);
      cover = max(cover,iron);
    }

    // Damp parapets, runoff from sill ends, and tea-coloured concrete.
    float rain = ilRunoff(ilAddress.x,seed,px.x);
    float age = .25+.74*fract(seed*.217);
    float eaves = (1.-smoothstep(.035,.12+.34*rain,y))*mix(1.,.44,step(1.,room.y));
    float sill = ilBand(edge-.285,.03,px.x+.071)*ilBand(y-.859,.101,px.y+.054);
    float damp = age*(plaster+cover*(1.-plaster))*max(eaves,sill)*(.15+.81*rain);
    face *= 1.-damp*vec3(.61,.73,.81);

    if (fine > 0. && choice.y > .83 && family < .68) {
      // Split AC casing, brackets, vent slots and the fan's circular guard.
      vec2 ac = vec2((choice.z>.5 ? x : -x)-.315,y-.608);
      float casing = ilBand(ac.x,.126,px.x)*ilBand(ac.y,.089,px.y);
      float shadow = ilBand(ac.x-.012,.138,px.x+.019)*ilBand(ac.y-.031,.101,px.y+.024);
      float bracket = ilBand(abs(ac.x)-.093,.008,px.x)*ilBand(ac.y-.092,.028,px.y);
      float fan = length((ac+vec2(.036,0.))*vec2(1.11,1.));
      float vent = ilBand(fan,.074,pixel);
      float hub = ilBand(fan,.019,pixel);
      float slots = ilBars(ac.y*46.,.38,px.y*46.);
      vec3 casingPaint = vec3(.74,.715,.65)*(1.-.27*step(.07,ac.y));
      vec3 unit = mix(casingPaint,vec3(.086+.14*slots+.17*hub),vent);
      face *= 1.-fine*max(.56*shadow,.81*bracket);
      face = mix(face,unit,casing*fine);
      cover = max(cover,casing*fine);
    }

    paint = mix(paint,face,resolve);
    cover *= resolve;
    nre.xy = clamp(nre.xy,vec2(.02),vec2(.98));
    glossRoughness = mix(glossRoughness,.77,cover);
    metal *= 1.-cover;
    emission *= 1.-cover;
  }
`;
