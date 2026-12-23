// SPDX-License-Identifier: 0BSD
// The shaders. The first row of `pathMap` is the path of the cloth, the
// second one the state: info(0) out, height of the roll, folds, woven part;
// info(1) ends, picks, bare warp, place of the fault; info(2) the touch, dark
// theme, time of the wave; info(3) to info(6) the camera; info(7) the label:
// its middle (end, pick), half of its size, and how much of it is there. GLSL has no
// reserved words here as names: `cast`, `half` and `sample` are some.
import { ENDS } from "../draft.ts";
import { CORE, LENGTH, PICKS, PLY, SAMPLES, WIDTH } from "./geometry.ts";

const head = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;
const shared = `
uniform sampler2D pathMap;
vec4 info(int n) { return texelFetch(pathMap, ivec2(n,1), 0); }
const float len=${LENGTH}, ply=${PLY};
// The width and the length of the cloth follow from its threads.
#define wide (${WIDTH}*info(1).x/${ENDS}.)
#define field (info(1).y/${PICKS}.)
const float tau=6.28318530718;
vec2 lightUV(vec3 pos) {
	return (pos.xz + vec2(.53,-.42)*pos.y + vec2(4.2,1.8))/vec2(8.4,14.);
}
`;
export function vertex(shadow: boolean): string {
	return head + shared + `
layout(location=0) in vec4 attr;
out vec3 pos;
out vec3 norm;
out vec2 uv;
flat out int kind;
out float rim;
out float spindle;
vec4 curve(float s) {
	float n=clamp(s,0.,len)*${SAMPLES - 1}.0/len;
	int i=int(n);
	return mix(texelFetch(pathMap,ivec2(i,0),0),
		texelFetch(pathMap,ivec2(min(i+1,${SAMPLES - 1}),0),0),fract(n));
}
float noise1(float x) { return fract(sin(x*72.73+9.17)*4375.13); }

vec3 surfaceAt(float u,float s,vec4 pose) {
	vec4 c=curve(s);
	float along=s-(len-pose.x);
	float edge=smoothstep(.75,1.55,along)*smoothstep(0.,.65,len-s);
	float v=along-.18*u+.08*sin(4.*u);
	float ridges=.12*exp(-5.4*(v-2.06)*(v-2.06))
		+.19*mix(.3,1.,smoothstep(.12,.88,u))*exp(-7.*(v-3.42-.25*u)*(v-3.42-.25*u));
	vec4 tap=info(2);
	float dist=length(vec2((u-tap.x)*wide,along-tap.y*pose.x));
	float wave=.065*sin(5.*(dist-4.*tap.w))*exp(-2.6*abs(dist-4.*tap.w))
		*sin(3.14159265*tap.w);
	float edgeDrift=.013*sin(3.1*s+u*4.)+.007*sin(9.*s+u);
	return vec3((u-.5)*wide+edgeDrift*edge, c.x+edge*(ridges*pose.z+wave), c.y);
}
void main() {
	vec4 pose=info(0), yarn=info(1);
	float u=attr.x, s=attr.y*len, layer=attr.w;
	kind=int(attr.z+.5);
	float stored=len-pose.x, boundary=stored+pose.x*pose.w;
	bool bare=yarn.z>.5;
	bool hide=false;
	rim=0.; spindle=0.;
	if(kind<=2) {
		// Collapse later strips onto the last complete pick.
		if(bare) s=min(s,boundary);
		pos=surfaceAt(u,s,pose);
		vec4 c=curve(s);
		norm=vec3(0.,c.zw);
		if(kind!=0) {
			pos-=norm*(ply-.002)*layer;
			norm=kind==1 ? vec3(sign(u-.5),0.,0.) : vec3(0.,-c.w,c.z);
			rim=layer;
		}
		uv=vec2(u,(s-(len-field))/field);
	} else if(kind==3) {
		float a=tau*layer+(pose.y-${CORE})*tau/ply;
		pos=vec3(u,pose.y+attr.y*cos(a),attr.y*sin(a));
		bool cap=abs(u)>=2.679;
		norm=cap ? vec3(sign(u),0.,0.) : normalize(vec3(.12*sign(u),cos(a),sin(a)));
		uv=vec2(u,layer);
		spindle=attr.y;
	} else if(kind==4 || kind==5) {
		bool longEnd=kind==4;
		float index=u, n=yarn.x;
		float endU=(index+.5)/n;
		float v=attr.y;
		hide=u>=n || (longEnd ? !bare || pose.w>=1. : bare);
		float from=longEnd ? boundary : len;
		// The ends of the warp lie a little beyond the place of the future hem.
		float travel=longEnd ? v*(len-from+.35+.4*noise1(u)) : v*(.1+.08*noise1(floor(u*.5))+.08*noise1(u));
		float inside=min(len,from+travel);
		pos=surfaceAt(endU,inside,pose);
		pos.z+=max(0.,from+travel-len);
		pos.y+=longEnd ? .004 : -.045*sin(v*1.5);
		pos.x+=(layer-.5)*(longEnd ? .012 : .015);
		if(!longEnd) pos.x+=v*v*(noise1(floor(u*.5))-.53)*.077;
		uv=vec2(endU,v);
		norm=vec3(0.,1.,0.);
	} else if(kind==6) {
		hide=yarn.w<0.;
		float a=attr.y*tau*1.27;
		float seam=len-field+field*max(0.,yarn.w);
		vec3 anchor=surfaceAt(0.,seam,pose);
		pos=vec3(anchor.x-.34*sin(a)-.3*attr.y,.018+.028*pow(1.-attr.y,2.),
			anchor.z+.27*(1.-cos(a))+.34*attr.y);
		pos.xz+=vec2(sin(a),cos(a))*(u-.5)*mix(.02,.012,attr.y);
		pos.y+=anchor.y*exp(-12.*attr.y);
		uv=attr.xy; norm=vec3(0.,1.,0.);
	} else {
		pos=vec3(mix(-42.,42.,u),0.,mix(-20.,42.,attr.y));
		norm=vec3(0.,1.,0.); uv=attr.xy;
	}
	vec4 world=vec4(pos,1.);
	${shadow ? `
	gl_Position=vec4(lightUV(pos)*2.-1.,.85-pos.y,1.);
	` : `
	vec4 screen=info(6);
	float depth=dot(info(5),world);
	vec2 xy=vec2(dot(info(3),world),dot(info(4),world));
	vec2 full=vec2(pos.x*screen.y,1.-(pos.z-screen.w)*screen.z);
	gl_Position=vec4(mix(xy,full*depth,screen.x),depth*.97-.6,depth);
	`}
	// Single threads are finer than the points of the shadow: floorInk has one even shade for all of them.
	if(hide ${shadow ? "|| kind==4" : ""}) gl_Position=vec4(2.,2.,2.,1.);
}
`;
}

const inputs = `
in vec3 pos;
in vec3 norm;
in vec2 uv;
flat in int kind;
in float rim;
in float spindle;
out vec4 ink;
`;
const gaps = `
bool missingRow(float pick, vec4 yarn) {
	float delta=(pick-yarn.w)*yarn.y;
	return yarn.w>=0. && abs(delta)<2.5;
}
`;
export const shadowInk = head + shared + inputs + gaps + `
void main() {
	if(kind<=2 && missingRow(uv.y,info(1)) && abs(fract(uv.x*info(1).x)-.5)>.3) discard;
	ink=vec4(min(pos.y*.66,1.),0.,0.,1.);
}
`;

export const floorInk = head + shared + inputs + `
uniform sampler2D heightMap;
void main() {
	vec2 st=lightUV(pos);
	if(any(lessThan(st,vec2(0.))) || any(greaterThan(st,vec2(1.)))) discard;
	vec4 mid=texture(heightMap,st);
	float radius=.0017+.012*max(mid.r,texture(heightMap,st+vec2(.007,0.)).r);
	float shade=mid.a*2.;
	for(int i=0;i<8;i++){
		float a=float(i)*2.39996;
		vec2 shift=vec2(cos(a),sin(a)*.6)*radius*sqrt(float(i)+.5);
		shade+=texture(heightMap,st+shift).a;
	}
	float roll=exp(-8.*abs(pos.z)-14.*max(abs(pos.x)-2.38,0.));
	float ends=texelFetch(pathMap,ivec2(${SAMPLES - 1},0),0).y+.4;
	float threads=info(1).z*smoothstep(.55,1.1,pos.z)*(1.-smoothstep(ends-.2,ends+.25,pos.z))*(1.-smoothstep(-.03,.06,abs(pos.x-.05)-wide*.5));
	float alpha=clamp(.027*shade+.16*roll+.05*threads,0.,.54);
	vec3 dye=mix(vec3(.095,.141,.15),vec3(.034,.028,.024),info(2).z);
	ink=vec4(dye*alpha,alpha);
}
`;

export const material = head + shared + inputs + gaps + `
uniform sampler2D draft;
uniform sampler2D endsMap;
uniform sampler2D logoMap;
vec3 encode(vec3 c) {
	c=c/(1.+.19*c);
	return mix(12.92*c,1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,
		step(vec3(.0031308),c));
}
void main() {
	vec4 yarn=info(1);
	vec3 n=normalize(norm);
	vec3 macroN=cross(dFdx(pos),dFdy(pos));
	macroN*=inversesqrt(max(1e-15,dot(macroN,macroN)));
	if(dot(macroN,n)<0.) macroN=-macroN;
	vec3 dye;
	float fibre=1., nap=.008;
	if(kind<=2) {
		vec2 count=yarn.xy;
		vec2 cell=uv*count;
		float footprint=max(fwidth(cell.x),fwidth(cell.y));
		float detail=1.-smoothstep(.28,.6,footprint);
		vec2 fine=max(fwidth(cell),vec2(.001));
		// Behind the first pick the bolt goes on with the body of the cloth.
		vec2 dx=dFdx(uv)*1.6, dy=dFdy(uv)*1.6;
		if(cell.y<0.) cell.y=8.+mod(cell.y,48.);
		cell=clamp(cell,vec2(0.),count-.002);
		vec2 st=cell/count;
		vec3 distant=textureGrad(draft,st,dx,dy).rgb;
		ivec2 ij=ivec2(cell);
		vec4 thread=texelFetch(draft,ij,0);
		int bits=int(round(thread.a*255.));
		// The edge between two crossings goes over one pixel, and not over a stair.
		vec2 border=floor(cell+.5);
		vec3 crossing=textureLod(draft,(border+clamp((cell-border)/fine,-.5,.5))/count,0.).rgb;
		bool warp=(bits&1)!=0;
		vec2 offset=fract(cell)-.5;
		float a=warp ? offset.x : offset.y;
		float along=warp ? offset.y : offset.x;
		float id=warp ? cell.x-offset.x : cell.y-offset.y;
		float slub=sin(id*31.87+sin(id*7.3));
		a*=1.+.05*slub;
		float shoulder=sqrt(max(.065,1.-3.75*a*a));
		bool dips=along<0. ? (bits&2)==0 : (bits&4)==0;
		float dive=dips ? pow(abs(along)*2.,3.) : 0.;
		float twist=sin(18.*along+11.*a+id)*.022;
		fibre=mix(.94,(.61+.48*shoulder-.17*dive+twist)*(1.+.05*slub),detail);
		vec3 across=warp ? vec3(1.,0.,0.) : vec3(0.,-n.z,n.y);
		n=normalize(mix(n,macroN,.7)+detail*across*a*.82);
		dye=mix(distant,crossing,detail);
		// Where rows are missing one sees the warp, and the page between it.
		if(missingRow(uv.y,yarn)) {
			if(abs(fract(uv.x*count.x)-.5)>.3) discard;
			dye=texture(endsMap,vec2(uv.x,.5)).rgb; fibre=.9;
		}
		// A label of linen that is sewn on, with the logo of the system in petrol yarn.
		vec4 patchAt=info(7);
		vec2 q=(uv*count-patchAt.xy)/vec2(${(ENDS / WIDTH).toFixed(3)},${PICKS}.)/patchAt.z;
		float rimQ=max(abs(q.x),abs(q.y));
		if(kind==0 && patchAt.w>0. && rimQ<1.07) {
			float px=max(fwidth(q.x),fwidth(q.y)), fineQ=1.-smoothstep(.012,.035,px);
			float logo=textureGrad(logoMap,q*.66+.5,dFdx(q)*.66,dFdy(q)*.66).r;
			// The yarn of the logo lies aslant, that of the label straight.
			float satin=.5+.5*sin((q.x*.8+q.y)*95.), ground=.5+.5*sin(q.x*120.)*sin(q.y*120.);
			vec3 linen=vec3(.80,.74,.61)*mix(1.,.93+.09*ground,fineQ);
			vec3 yarn2=vec3(.026,.075,.095)*mix(1.,.8+.5*satin,fineQ);
			float dash=step(.45,fract((abs(q.x)>abs(q.y) ? q.y : q.x)*9.+.25));
			float seamQ=(1.-smoothstep(.018,.018+px,abs(rimQ-.86)))*dash;
			vec3 label=mix(mix(linen,yarn2,smoothstep(.35,.65,logo)),vec3(.24,.075,.09),seamQ*.8);
			float cover=1.-smoothstep(1.-px,1.,rimQ);
			dye=mix(dye*mix(1.,.72,1.-smoothstep(1.,1.07,rimQ)),label,cover);
			fibre=mix(fibre,1.,cover);
			n=normalize(mix(n,normalize(mix(norm,macroN,.7)),cover));
		}
		if(kind!=0) {
			dye*=kind==2 ? mix(.84,.72,rim) : .65+.17*sin(rim*9.);
			n=normalize(norm);
		}
		if(yarn.z>.5 && info(0).w<1.) {
			float tip=1.-(1.-info(0).w)*info(0).x/field;
			dye+=vec3(.07,.055,.03)*(1.-smoothstep(0.,1.2,abs(uv.y-tip)*count.y));
		}
	} else if(kind==3) {
		bool cap=abs(pos.x)>2.678;
		float ring=cap ? spindle*180.+.55*sin(uv.y*tau*3.) :
			uv.y*175.+1.8*sin(tau*7.*uv.y)+.7*sin(pos.x*4.7)+.38*sin(pos.x*13.);
		float grain=.5+.5*sin(ring);
		dye=mix(vec3(.23,.128,.063),vec3(.48,.32,.169),.46+.15*grain);
		n=normalize(mix(n,macroN,.35)); nap=.028;
	} else if(kind==6) {
		dye=mix(vec3(.323,.044,.027),vec3(.768,.324,.237),info(2).z);
	} else {
		dye=texture(endsMap,vec2(uv.x,.5)).rgb;
	}
	vec3 key=normalize(vec3(-.53,1.,.42));
	float diffuse=max(0.,dot(n,key));
	float spec=pow(max(0.,dot(n,normalize(key+vec3(.18,.63,.75)))),9.);
	float ao=1.-.15*exp(-6.*max(pos.y,0.))*exp(-1.8*abs(pos.z));
	vec3 lit=dye*fibre*ao*(vec3(.45,.48,.51)+vec3(.78,.733,.659)*diffuse)+nap*spec;
	lit*=mix(1.,.87,info(2).z);
	float grain=fract(dot(gl_FragCoord.xy,vec2(.75487767,.56984029)))-.5;
	ink=vec4(encode(lit)+grain/255.,1.);
}
`;
