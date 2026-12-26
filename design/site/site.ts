// SPDX-License-Identifier: 0BSD
import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync, existsSync } from "node:fs"
import { resolve, dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { stripTypeScriptTypes } from "node:module"
import { createHash } from "node:crypto"
import { deflateSync } from "node:zlib"
import { checkIds, words } from "../../app/src/words.ts"
import type { Release } from "../../app/src/release.ts"
import { systemWords } from "../../app/src/setup/words.ts"
import { en, topics, faultKeys, groups } from "./words.ts"
import { offersDesktop, offersFirefox } from "./offer.ts"
import { escape as esc, examples, libraryHTML, photo } from "./home.ts"

const src=dirname(fileURLToPath(import.meta.url))
if(!process.argv[2])throw Error("Usage: node site.ts OUT")
const out=resolve(process.argv[2])
const publish=process.argv[3]==="--publish"
const documents:Record<string,string>={}
const w=en.ui
if(publish && process.argv[4]!=="--release")throw Error("Pass the release on stdin with --publish --release")
const release:Release|null=publish?JSON.parse(readFileSync(0,"utf8")):null
const available=Object.entries(release?.systems??{})
const graphical=available.filter(([,s])=>offersDesktop(s))
const firefox=available.find(([id,s])=>id==="debian" && offersFirefox(s))??available.find(([,s])=>offersFirefox(s))
const systemNames=new Intl.ListFormat(en.lang).format(available.map(([id,s])=>{
	const title=systemWords(id,s.title).title
	return s.version && !title.endsWith(" "+s.version)?`${title} ${s.version}`:title
}))
const availability=graphical.length?w.withDesktop(systemNames):w.withTerminal(systemNames)
const desktopSystem=firefox?systemWords(firefox[0],firefox[1].title).title:"Debian"
const read=(p:string)=>readFileSync(join(src,p),"utf8")
const outputs=new Set<string>()
const links:{from:string,to:string}[]=[]
function put(path:string,data:Uint8Array|string){
	const target=join(out,path)
	mkdirSync(dirname(target),{recursive:true});writeFileSync(target,data);outputs.add("/"+path)
}
const css=["tokens","base","setup","machine","site"]
const supplied=["desktop","firefox","relief","alpine","terminal-rest"].flatMap(k=>["light","dark"].map(t=>`${k}-${t}.webp`))
const defaultSystem=release?.system ?? "alpine"
const namedTerminal=["debian","arch","ubuntu"].includes(defaultSystem)
const terminalName=namedTerminal?systemWords(defaultSystem,release!.systems[defaultSystem]!.title).title:"Alpine Linux"
const terminalFile=namedTerminal?`${defaultSystem}-terminal-light.webp`:"alpine-light.webp"
function terminalPicture(alt=""){
	if(defaultSystem==="debian"){
		return `<picture><source media="screen and (prefers-color-scheme: dark)" srcset="/debian-prompt-dark.webp"><img width="786" height="54" src="/debian-prompt-light.webp" alt="${esc(alt)}"></picture>`
	}
	if(namedTerminal)return `<picture><img width="800" height="500" src="/${terminalFile}" alt="${esc(alt)}"></picture>`
	return photo("alpine",alt)
}
const terminalClass=defaultSystem==="debian"?"terminal-screen terminal-prompt":namedTerminal?"terminal-screen":"terminal-example"
const assets=new Set(["app.css","help.css","help-search.js","help-search.json",...supplied])
if(publish){
	put("help.css",read("site.css"))
	for(const name of supplied)put(name,readFileSync(join(src,"pictures",name)))
	const manifest=JSON.parse(readFileSync(join(src,"../../app/page/manifest.webmanifest"),"utf8"))
	const terminal=manifest.screenshots.find((s:{src:string})=>s.src.endsWith("debian-terminal-light.webp"))
	terminal.src="%BASE%"+terminalFile
	terminal.label=w.installTerminal(terminalName)
	if(!supplied.includes(terminalFile)){
		assets.add(terminalFile)
		put(terminalFile,readFileSync(join(src,"pictures",terminalFile)))
	}
	if(defaultSystem==="debian")for(const theme of ["light","dark"]){
		const shot=`debian-prompt-${theme}.webp`
		assets.add(shot)
		put(shot,readFileSync(join(src,"../scene/photos",`debian-terminal-${theme}-1x-text3.webp`)))
	}
	if(!firefox)manifest.screenshots=[terminal]
	put("manifest.webmanifest",JSON.stringify(manifest,null,2)+"\n")
	for(const name of ["app.css","help-search.js"]){
		if(!existsSync(join(out,name)))throw Error("Missing page asset: "+name)
		outputs.add("/"+name)
	}
	for(const name of ["index.html","manifest.webmanifest","icon.svg"])outputs.add("/"+name)
}else{
for(const asset of [...css.slice(0,4).map(s=>s+".css"),"familjen.woff2","atkinson.woff2",...supplied]){
	if(!existsSync(join(out,asset)))throw Error(`Missing supplied asset: ${asset}`)
	outputs.add("/"+asset)
}
put("site.css",read("site.css"));put("icon.svg",read("icon.svg"))
for(const name of ["home","help","find","words","browser"]){
	const js=stripTypeScriptTypes(read(name+".ts"),{mode:"strip"}).replace(/(from "\.\/[a-z-]+)\.ts"/g,'$1.js"')
	put(name+".js",js)
}
}
const link=(url:string,text:string,current=false)=>`<a href="${esc(url)}"${current?' aria-current="page"':""}>${esc(text)}</a>`
const pathOf=(slug:string)=>`/help/${slug}/`
const helpHome="/help/"
const real="https://bunix.ajam.dev/"
const github="https://github.com/PodUtils/bunix"
const routeFile=(url:string)=>url.slice(1)+(url.endsWith("/")?"index.html":"")
const pages=new Map<string,{title:string,html:string,body:string,sections:string[],intro?:string}>()
const external=new Set([real,github,github+"/issues",github+"/security/advisories/new",
	...["SECURITY.md","inputs.lock.json","THIRD_PARTY.md","docs/design.md","docs/hosting.md","TODO/PROGRESS.md"].map(p=>github+"/blob/main/"+p)])
function inline(source:string){
	const pattern=/`([^`\n]+)`|\[([^\[\]]+)\]\(([^()\s]+)\)/g
	let result="",last=0
	function plain(s:string){if(/[[\]`<>]/.test(s))throw Error("Invalid inline markup: "+s);return esc(s)}
	for(const m of source.matchAll(pattern)){
		result+=plain(source.slice(last,m.index))
		if(m[1])result+=`<code>${esc(m[1])}</code>`
		else{
			if(!m[3]!.startsWith("/")&&!external.has(m[3]!))throw Error("Unknown link: "+m[3])
			result+=link(m[3]!,m[2]!)
		}
		last=m.index!+m[0].length
	}
	return result+plain(source.slice(last))
}
function markdown(md:string,slug:string){
	const lines=md.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n").trim().split("\n")
	const first=lines.shift()
	if(!first?.startsWith("# ")||first.length<3)throw Error("Missing title: "+slug)
	const title=first.slice(2),sections:string[]=[]
	let intro="",html="",list="",code:string[]|null=null
	function endList(){if(list){html+=`</${list}>`;list=""}}
	for(const line of lines){
		if(code!==null){
			if(line==="```"){html+=`<pre><code>${esc(code.join("\n"))}</code></pre>`;code=null}else code.push(line)
			continue
		}
		const li=line.match(/^(- |1\. )(.+)$/)
		if(li){
			const kind=li[1]==="- "?"ul":"ol"
			if(kind!==list){endList();list=kind;html+=`<${kind}>`}
			html+=`<li>${inline(li[2]!)}</li>`;continue
		}
		endList()
		if(!line)continue
		if(line==="```"){code=[];continue}
		if(line.startsWith("## ")){
			const heading=line.slice(3)
			if(!heading)throw Error("Empty heading: "+slug)
			sections.push(heading)
			html+=`<h2 id="s${sections.length}">${esc(heading)}</h2>`;continue
		}
		if(line.startsWith("!fault ")){
			const key=line.slice(7)
			if(!faultKeys.some(k=>k===key))throw Error("Unknown fault "+key)
			html+=`<p>${link(pathOf("faults/"+key),en.faults[key as keyof typeof en.faults][1])}</p>`;continue
		}
		if(/^(?:\s|[#>*!|~]|\d+[.)]\s|[-+]\s|---)/.test(line))throw Error(`Unsupported Markdown in ${slug}: ${line}`)
		const paragraph=`<p>${inline(line)}</p>`
		if(!intro && !html)intro=paragraph
		else html+=paragraph
	}
	endList()
	if(code!==null)throw Error("Unclosed code block: "+slug)
	return {title,sections,intro,html,body:lines.join(" ")}
}
const ordered=topics.flat()
const expected=new Set(ordered.map(s=>s.replace("developers/","dev-")+".md"))
for(const file of readdirSync(join(src,"pages"))){
	if(!expected.has(file))throw Error("Unknown help source: "+file)
}
for(const slug of ordered){
	const source=slug==="first-steps" && release && !firefox?"variants/firefox.md":"pages/"+slug.replace("developers/","dev-")+".md"
	const page=markdown(read(source),slug)
	const fields:Record<string,string>={availability,desktopSystem,terminalSystem:terminalName}
	const fill=(s:string,encode:(v:string)=>string)=>s.replace(/\{(availability|desktopSystem|terminalSystem)\}/g,(_,key:string)=>encode(fields[key]!))
	page.intro=fill(page.intro,esc)
	page.html=fill(page.html,esc)
	page.body=fill(page.body,s=>s)
	pages.set(slug,page)
}
for(const id of [...Object.keys(words.codes),...checkIds,"unknown"]){
	if(!Object.hasOwn(en.faults,id))throw Error("Missing fault page: "+id)
}
const faultMessages:Record<string,string|undefined>={
	...words.codes, "disk-full":[words.codes["disk-full"],words.stalled].join(" "), "desktop-start":words.desktopFailed, unknown:words.unknown, space:words.siteFull, low:words.low,
	"content-offline":[words.codes["content-offline"],words.offline,words.silent].join(" "),
	"browser-check":words.checkIncomplete, speed:words.noSpeedSample
}
for(const code of faultKeys){
	const [,title,what,loss,steps]=en.faults[code]
	const html=`<p class="lead">${esc(what)}</p><h2 id="s1">${w.loss}</h2><p>${esc(loss)}</p><h2 id="s2">${w.now}</h2>
	<ol>${steps.split("|").map(s=>`<li>${esc(s)}</li>`).join("")}</ol><h2 id="s3">${w.report}</h2><p>${w.reportLine}</p>
	<p><code>${code}</code></p><p>${link(pathOf("developers/report"),w.reportLink)}</p>`
	pages.set("faults/"+code,{title,html,body:[what,loss,steps,code,faultMessages[code]].filter(Boolean).join(" "),sections:[w.loss,w.now,w.report]})
}

const productPage=readFileSync(join(src,"../../app/page/index.html"),"utf8")
const brand=productPage.match(/<svg class="brand"[\s\S]*?<\/svg>/)?.[0]
if(!brand)throw Error("The Linux page has no brand")
function header(url:string){
	return `<a class="skip" href="#content">${w.skip}</a><header class="site-head"><a href="/?home" class="wordmark">${brand}</a>
	<nav>${link("/?home",w.home,url==="/")} ${link(helpHome,w.help,url===helpHome)}</nav></header>`
}
function documentPage(url:string,title:string,body:string,attrs=""){
	const page=`<!doctype html><html lang="${en.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
	<meta name="color-scheme" content="light dark"><meta name="theme-color" media="(prefers-color-scheme:light)" content="#eeefea"><meta name="theme-color" media="(prefers-color-scheme:dark)" content="#24211e">
	<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'">
	<title>${esc(title)} · bunix</title><link rel="icon" href="/icon.svg"><link rel="manifest" href="/manifest.webmanifest">
	${(publish?["app","help"]:css).map(n=>`<link rel="stylesheet" href="/${n}.css">`).join("")}<script type="module" src="/${publish?"help-search":"browser"}.js"></script></head>
	<body class="bunix-site" ${url.startsWith("/help/")?"data-help":""} ${publish?"":"data-preview-site"} ${attrs}>${header(url)}<main id="content" tabindex="-1">${body}</main>
	<p id="environment" role="status" hidden></p><footer class="site-foot">${link(helpHome,w.help)} ${link("/help/faults/",w.faults)} ${link("/help/developers/",w.developers)} ${publish?"":link("/examples/",w.examples)}</footer></body></html>`
	for(const m of page.matchAll(/(?:href|src|srcset)="([^"]+)"/g))links.push({from:url,to:m[1]!.replaceAll("&amp;","&")})
	if(publish){
		const root="../".repeat(url.split("/").filter(Boolean).length)
		documents[url.slice(1)]=page.replace(/(href|src|srcset)="\/([^"]*)"/g,(_,attr,path:string)=>
			`${attr}="${root}${assets.has(path)?"%BASE%":""}${path}"`)
		outputs.add("/"+routeFile(url))
	}else put(routeFile(url),page)
}
const topicLink=(slug:string)=>link(pathOf(slug),pages.get(slug)!.title)
function groupLinks(ids:string[], current=""){
	return `<ul class="topic-list">${ids.map(s=>`<li><a href="${pathOf(s)}"${s===current?' aria-current="page"':""}>${esc(pages.get(s)!.title)}</a></li>`).join("")}</ul>`
}
function directory(i:number){
	return `<section><h2>${w.groups[i]}</h2>${groupLinks(topics[i]!)}</section>`
}
const search=`<form id="search-help" role="search" hidden><label for="find">${w.search}</label><div><input id="find" type="search" placeholder="${w.find}"><button type="reset" hidden>${w.clear}</button></div></form>
	<p id="match-status" role="status"></p><ul id="matches"></ul>`
const searchIndex=[...pages].map(([slug,p])=>({title:p.title,url:pathOf(slug),body:[p.body,en.searchPhrases[slug]].filter(Boolean).join(" ")}))
put(publish?"help-search.json":"search.json",JSON.stringify(searchIndex))
const starts=topics[0]!.map(slug=>`<li${slug==="text-only"?` class="${terminalClass}"`:""}><a href="${pathOf(slug)}">${slug==="first-steps"?photo("firefox"):terminalPicture()}<span>${esc(pages.get(slug)!.title)}</span></a></li>`).join("")
documentPage(helpHome,w.help,`<h1>${w.help}</h1>${search}<section class="guide-start"><h2>${w.first}</h2><ul>${starts}</ul></section>
	<div class="directory">${[1,2].map(directory).join("")}<section><h2>${link("/help/faults/",w.faults)}</h2></section>
	<section><h2>${link("/help/developers/",w.developers)}</h2></section></div>`)
documentPage("/help/developers/",w.developers,`<p>${link(helpHome,w.help)}</p><h1>${w.developers}</h1>${groupLinks(topics[3]!)}`)
const faultList=groups.map(g=>`<section><h2>${w[g]}</h2><ul>${faultKeys.filter(k=>en.faults[k][0]===g).map(k=>`<li>${link(pathOf("faults/"+k),en.faults[k][1])} <code>${k}</code></li>`).join("")}</ul></section>`).join("")
for(const address of (publish?["/help/faults/"]:["/help/faults/","/faults/"]))documentPage(address,w.faults,`<h1>${w.faults}</h1>${search}<div class="directory">${faultList}</div>`)
for(const [slug,p] of pages){
	const section=topics.find(g=>g.includes(slug))
	const isFault=slug.startsWith("faults/"),dev=slug.startsWith("developers/")
	const trail=isFault?link("/help/faults/",w.faults):dev?link("/help/developers/",w.developers):link(helpHome,w.contents)
	const next=section?.[section.indexOf(slug)+1]
	const nav=isFault?`<p><code>${esc(slug.slice(7))}</code></p>`:groupLinks(dev?topics[3]!:topics.slice(0,3).flat(),slug)
	const picture=slug==="first-steps"?photo("firefox",w.snapshot):slug==="text-only"?terminalPicture(defaultSystem==="debian"?w.promptExample:w.installTerminal(terminalName)):""
	documentPage(pathOf(slug),p.title,`<div class="reading"><article class="prose">
	<h1>${esc(p.title)}</h1>${p.intro??""}${picture?`<figure${slug==="text-only"?` class="${terminalClass}"`:""}>${picture}</figure>`:""}
	${!isFault && p.sections.length>=4?`<nav class="within" aria-label="${w.onPage}"><details><summary>${w.onPage}</summary><ul>${p.sections.map((s,i)=>`<li>${link("#s"+(i+1),s)}</li>`).join("")}</ul></details></nav>`:""}
	${p.html}${next?`<footer>${w.next} · ${topicLink(next)}</footer>`:""}</article>
	<aside class="doc-index"><nav aria-label="${w.contents}">${trail}${nav}</nav></aside></div>`)
}
if(!publish){
function demoNote(){return `<p class="demo-note">${w.demo} ${link(real,w.test)}</p>`}
for(const [url,count] of [["/",6],["/examples/none/",0],["/examples/one/",1],["/examples/six/",6],["/open/",6]] as const){
	documentPage(url,w.home,`<div id="library">${libraryHTML(examples(count))}</div>${demoNote()}`,
		url.startsWith("/examples/")?`data-fixture="${count}"`:"")
}
const buttons=`<a href="/help/" data-panel-toggle>${w.helpOpen}</a>`
const panel=`<aside class="context-panel" id="context-help" hidden></aside>`
for(const [i,s] of w.setupPages.entries()){
	const [step,title,text]=s, prev=w.setupPages[i-1],next=w.setupPages[i+1]
	documentPage(`/setup/${step}/`,title,`<div class="scene-layout"><article><p class="quiet">${w.setup}</p><h1>${title}</h1><p>${text}</p>
	<div class="controls">${link(real,w.startReal)} ${buttons}</div>${panel}
	<nav class="example-nav">${prev?link(`/setup/${prev[0]}/`,w.stageBack):""} ${next?link(`/setup/${next[0]}/`,w.stageNext):link("/computer/",w.exampleReady)}</nav></article>
	<figure>${photo(i<6 || step==="ready"?"desktop":"relief",w.preview)}</figure></div>${demoNote()}`,`data-context="setup" data-step="${step}"`)
}
for(const [url,ctx] of [["/computer/","machine"],["/examples/panel/","machine"],["/examples/network/","network"],["/examples/starting/","steps"]]){
	const starting=ctx==="steps"
	documentPage(url!,starting?w.starting:w.panel,`<article class="machine-example"><h1 id="computer-name">${starting?w.starting:w.current}</h1>
	<p id="computer-info">${starting?w.startingBody:ctx==="network"?w.networkBody:w.workBody}</p>
	<div id="computer-screen">${photo("desktop",w.preview)}</div><nav class="machine-bar">${link("/?home",w.backHome)} ${buttons} ${link(real,w.test)}</nav>${panel}</article>${demoNote()}`,
		`data-context="${ctx}" ${url==="/computer/"?"data-computer":"data-panel-open"}`)
}
documentPage("/examples/problem/",w.problem,`<div id="problem" class="scene-layout"><article><h1>${w.problemTitle}</h1><p>${w.problemText}</p><p>${w.problemLoss}</p>
	<div class="controls">${link("/setup/progress/",w.exampleRetry)} ${link("/help/faults/disk-full/",w.faultHelp)} ${buttons}</div>${panel}
	<details><summary>${w.details}</summary><code>disk-full</code></details></article><figure class="failed-shot" role="img" aria-label="${w.failedShot}">${photo("desktop")}${photo("relief")}</figure></div>${demoNote()}`,`data-context="problem"`)
documentPage("/examples/",w.stateTitle,`<h1>${w.stateTitle}</h1><ul class="topic-list">${[
	["/examples/none/",w.none],["/examples/one/",w.one],["/examples/one/?home",w.backOne],["/examples/six/",w.six],["/computer/",w.work],
	["/examples/panel/",w.panel],["/examples/network/",w.network],["/examples/starting/",w.starting],["/examples/problem/",w.problem],
	...w.setupPages.map(s=>[`/setup/${s[0]}/`,s[1]])
].map(([url,t])=>`<li>${link(url!,t!)}</li>`).join("")}</ul>`)

// Generate raster install icons from the same eight rectangles as icon.svg.
function crc(b:Buffer){
	let v=0xffffffff
	for(const x of b){v^=x;for(let i=0;i<8;i++)v=(v>>>1)^((v&1)?0xedb88320:0)}
	return (v^0xffffffff)>>>0
}
function chunk(type:string,b:Buffer){
	const n=Buffer.alloc(4),c=Buffer.alloc(4),t=Buffer.from(type)
	n.writeUInt32BE(b.length);c.writeUInt32BE(crc(Buffer.concat([t,b])))
	return Buffer.concat([n,t,b,c])
}
const mark=read("icon.svg")
for(const size of [192,512]){
	const raw=Buffer.alloc((1+size*3)*size)
	const shapes=[...mark.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" fill="#([a-f\d]{6})"/gi)].map(m=>({
		x:+m[1]!,y:+m[2]!,w:+m[3]!,h:+m[4]!,rgb:Buffer.from(m[5]!,"hex")
	}))
	for(let y=0;y<size;y++)for(let x=0;x<size;x++){
		const u=(x+.5)*32/size,v=(y+.5)*32/size
		const p=shapes.findLast(r=>r.x<=u&&u<r.x+r.w&&r.y<=v&&v<r.y+r.h)!
		p.rgb.copy(raw,y*(1+size*3)+1+x*3)
	}
	const hdr=Buffer.alloc(13);hdr.writeUInt32BE(size);hdr.writeUInt32BE(size,4);hdr[8]=8;hdr[9]=2
	put(`icon-${size}.png`,Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),chunk("IHDR",hdr),chunk("IDAT",deflateSync(raw)),chunk("IEND",Buffer.alloc(0))]))
}
const manifest=JSON.parse(read("manifest.webmanifest"))
manifest.name=w.manifestName;manifest.description=w.manifestDescription
manifest.shortcuts.forEach((s:{name:string},i:number)=>s.name=[w.open,w.new,w.help][i]!)
manifest.screenshots[0].label=w.snapshot
put("manifest.webmanifest",JSON.stringify(manifest,null,2))
for(const url of [manifest.start_url,...manifest.shortcuts.map((s:{url:string})=>s.url),manifest.file_handlers[0].action,...manifest.icons.map((s:{src:string})=>s.src),manifest.screenshots[0].src])links.push({from:"/",to:url})
}
for(const {from,to} of links){
	if(external.has(to))continue
	const u=new URL(to,"https://local.invalid"+from)
	if(u.origin!=="https://local.invalid")throw Error("Unverified external link "+to)
	const file=routeFile(u.pathname)
	if(!outputs.has("/"+file))throw Error(`Dead link from ${from}: ${to}`)
	if(u.hash&&!(documents[u.pathname.slice(1)]??readFileSync(join(out,file),"utf8")).includes(`id="${u.hash.slice(1)}"`))throw Error(`Missing anchor: ${from} ${to}`)
}
if(publish){
	put("help-pages.json",JSON.stringify({format:1,pages:documents}))
}else{
// The review shell owns its cache only. The Linux application has its own worker.
const paths=[...outputs].sort(),hash=createHash("sha256")
for(const p of paths){hash.update(p);hash.update(readFileSync(join(out,p.slice(1))))}
const cache="bunix-site-preview-"+hash.digest("hex").slice(0,16)
put("preview-worker.js",`const cache=${JSON.stringify(cache)},files=${JSON.stringify(paths)};
self.addEventListener("install",e=>e.waitUntil(caches.open(cache).then(c=>c.addAll(files))));
self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith("bunix-site-preview-")&&k!==cache).map(k=>caches.delete(k))))));
self.addEventListener("fetch",e=>{const u=new URL(e.request.url);if(e.request.method!=="GET"||u.origin!==location.origin)return;
const key=u.pathname.endsWith("/")?u.pathname+"index.html":u.pathname;if(!files.includes(key))return;
e.respondWith(caches.open(cache).then(c=>c.match(key)).then(r=>r||fetch(e.request)));});`)
}
