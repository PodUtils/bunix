// SPDX-License-Identifier: 0BSD
import { en } from "./words.ts"

const w = en.ui
export const escape = (s: unknown) => String(s).replace(/[&<>"']/g, c => ({
	"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
}[c]!))
export interface Machine {
	id: string
	title: string
	system: string
	state: "asleep" | "running" | "unfinished"
	bytes: number | null
	used: number
	picture: { light: string; dark: string }
}
export interface Library {
	list(): Promise<Machine[]>
	open(id: string): void
	setup(): void
	rename(id: string, title: string): Promise<void>
	copy(id: string): Promise<void>
	remove(id: string): Promise<void>
	save(id: string): Promise<void>
	importFile(file: File): Promise<void>
}

export function examples(n: number): Machine[] {
	return w.exampleName.slice(0,n).map((title,i) => {
		const state = i===3 ? "unfinished" : i===1 || i===2 ? "running" : "asleep"
		const terminal = i===2 || i===5
		const image = terminal ? (state==="running" ? "alpine" : "terminal-rest") : state==="running" ? "desktop" : "relief"
		return {id:`sample-${i+1}`, title, system:terminal ? "Alpine Linux" : "Debian",
			state, bytes:[1900e6,810e6,189e6,430e6,1530e6,620e6][i]!,
			used:Date.UTC(2026,11,23-i,14-i,20),picture:{ light:`/${image}-light.webp`,dark:`/${image}-dark.webp` }}
	})
}
export function shot(pair: Machine["picture"], alt = "") {
	return `<picture><source media="screen and (prefers-color-scheme: dark)" srcset="${escape(pair.dark)}"><img width="800" height="500" src="${escape(pair.light)}" alt="${escape(alt)}"></picture>`
}
export function photo(kind: string, alt = "") {
	return shot({light:`/${kind}-light.webp`,dark:`/${kind}-dark.webp`},alt)
}
function openWord(m: Machine) {
	return m.state==="unfinished" ? w.resume : m.state==="asleep" ? w.wake : w.other
}
function item(m: Machine, lead: boolean) {
	const date = new Date(m.used)
	const size = m.bytes===null ? w.unknownSize : new Intl.NumberFormat(en.lang,{
		style:"unit",unit:m.bytes>=1e9?"gigabyte":"megabyte",unitDisplay:"short",maximumFractionDigits:1
	}).format(m.bytes/(m.bytes>=1e9?1e9:1e6))
	return `<article class="${lead?"selected-machine":"machine-line"}" data-id="${escape(m.id)}">
	<div class="machine-picture">${shot(m.picture)}</div><div class="machine-info">
	<p class="machine-kind">${escape(m.system)} <span>·</span> ${w[m.state]}</p><h2>${escape(m.title)}</h2>
	<dl><div><dt>${w.recent}</dt><dd><time datetime="${date.toISOString()}">${escape(date.toLocaleString(en.lang,{dateStyle:"medium",timeStyle:"short"}))}</time></dd></div>
	<div><dt>${w.drive}</dt><dd>${escape(size)}</dd></div></dl>
	<div class="controls"><a data-act="open" class="${lead?"primary":""}" aria-label="${escape(openWord(m)+" — "+m.title)}" href="/computer/?m=${encodeURIComponent(m.id)}">${openWord(m)}</a>
	<button data-act="actions" aria-haspopup="dialog" aria-label="${escape(w.actions+" — "+m.title)}">${w.actions}</button></div></div></article>`
}
export function libraryHTML(records: Machine[]) {
	const all = [...records].sort((a,b)=>b.used-a.used)
	return `<h1 tabindex="-1">${w.home}</h1>${all.length ? item(all[0]!,true) : `<div class="empty"><h2>${w.empty}</h2><p>${w.emptyBody}</p></div>`}
	<div class="library-tools"><a href="/setup/welcome/" data-act="setup">${all.length?w.new:w.start}</a>
	<button data-act="import">${w.import}</button></div>${all.length>1?`<h2 class="list-heading">${w.rest}</h2>${all.slice(1).map(m=>item(m,false)).join("")}`:""}`
}
export function initialMachine(records: Machine[], requested: string | null, back: boolean) {
	if (requested) return records.find(m=>m.id===requested)?.id ?? null
	return !back && records.length===1 ? records[0]!.id : null
}

function question(title: string, body: string, confirm: string, name?: string): Promise<string | null> {
	const d = document.createElement("dialog")
	d.setAttribute("aria-labelledby","library-question")
	d.innerHTML = `<form method="dialog"><h2 id="library-question">${escape(title)}</h2><p>${escape(body)}</p>
	${name===undefined?"":`<label>${w.name}<input name="title" required maxlength="120" type="text" value="${escape(name)}"></label>`}
	<div class="controls"><button value="cancel" formnovalidate>${w.cancel}</button><button class="main" value="ok">${escape(confirm)}</button></div></form>`
	document.body.append(d)
	return new Promise(resolve=>{
		d.addEventListener("close",()=>{
			const value=d.querySelector("input")?.value.trim() ?? ""
			d.remove()
			resolve(d.returnValue==="ok"?value:null)
		},{once:true})
		d.showModal()
		if (name!==undefined) d.querySelector("input")?.select()
	})
}
async function choose(m: Machine) {
	const d=document.createElement("dialog")
	d.setAttribute("aria-labelledby","library-menu")
	d.innerHTML=`<h2 id="library-menu">${escape(m.title)}</h2><form method="dialog" class="action-list">${(["rename","save","copy","delete","close"] as const).map(k=>`<button value="${k}" class="${k==="delete"?"danger":"plain"}">${w[k]}</button>`).join("")}</form>`
	document.body.append(d)
	return new Promise<string>(resolve=>{
		d.onclose=()=>{d.remove();resolve(d.returnValue)}
		d.showModal()
	})
}

interface Launch {
	setConsumer(callback: (params:{files?:{getFile():Promise<File>}[]})=>void): void
}
export async function mountHome(root: HTMLElement, api: Library, opts:{ back?:boolean; requested?:string|null; demo?:boolean }={}) {
	const note=document.createElement("p")
	note.setAttribute("role","status")
	root.after(note)
	let all=await api.list()
	const start=initialMachine(all,opts.requested??null,!!opts.back)
	if (start) {api.open(start);return}
	root.innerHTML=libraryHTML(all)
	let busy=false
	const input=document.createElement("input")
	input.type="file"
	input.accept=".bunix"
	input.hidden=true
	root.after(input)
	async function importOne(f:File) {
		if (!/\.bunix$/i.test(f.name)) {note.textContent=w.badFile;return}
		const result=await question(w.importTitle,`${f.name} — ${w.importText}`,w.import)
		if(result!==null) await api.importFile(f)
	}
	let queue=Promise.resolve()
	function receive(f:File) {
		queue=queue.then(()=>importOne(f)).catch(()=>{note.textContent=w.error})
	}
	input.onchange=()=>{const f=input.files?.[0];input.value="";if(f)receive(f)}
	const launch=(window as Window & {launchQueue?:Launch}).launchQueue
	launch?.setConsumer(({files})=>{
		for(const handle of files??[]) void handle.getFile().then(receive,()=>{note.textContent=w.error})
	})
	root.onclick=async e=>{
		const button=(e.target as Element).closest<HTMLElement>("[data-act]")
		if(!button || busy)return
		const action=button.dataset.act
		const id=button.closest<HTMLElement>("[data-id]")?.dataset.id
		const m=all.find(v=>v.id===id)
		e.preventDefault()
		if(action==="setup"){api.setup();return}
		if(action==="import"){input.click();return}
		if(!m)return
		if(action==="open"){api.open(m.id);return}
		busy=true
		try {
			const key=await choose(m)
			if(key==="save"){await api.save(m.id);return}
			if(key==="rename"){
				const title=await question(w.rename,m.title,w.change,m.title)
				if(title===null)return
				if(!title){note.textContent=w.badName;return}
				await api.rename(m.id,title)
				note.textContent=w.renamed
			}else if(key==="delete" || key==="copy"){
				const del=key==="delete"
				if(await question(del?w.confirmDelete:w.confirmCopy,`${m.title} — ${del?w.deleteText:w.copyText}`,w[key])===null)return
				if(del)await api.remove(m.id)
				else await api.copy(m.id)
				note.textContent=del?w.deleted:w.copied
			}else return
			all=await api.list()
			root.innerHTML=libraryHTML(all)
			const row=Array.from(root.querySelectorAll<HTMLElement>("[data-id]")).find(el=>el.dataset.id===id)
			;(row?.querySelector<HTMLElement>("[data-act=actions]") ?? root.querySelector<HTMLElement>("h1"))?.focus()
		}catch{note.textContent=w.error}finally{busy=false}
	}
}

export function demoLibrary(count?: number): Library {
	const key="bunix-design-example-library-v3"
	let data=examples(count??6)
	try {
		const raw=sessionStorage.getItem(key)
		if(count===undefined && raw) data=JSON.parse(raw)
		sessionStorage.setItem(key,JSON.stringify(data))
	}catch{/* The example also works in memory. */}
	function keep(){
		try{sessionStorage.setItem(key,JSON.stringify(data))}
		catch{const note=document.querySelector("[role=status]");if(note)note.textContent=w.notStored}
	}
	function get(id:string){const m=data.find(v=>v.id===id);if(!m)throw Error(id);return m}
	return {
		async list(){return data},
		open(id){location.assign(get(id).state==="unfinished"?"/setup/progress/":`/computer/?m=${encodeURIComponent(id)}`)},
		setup(){location.assign("/setup/welcome/")},
		async rename(id,title){get(id).title=title;keep()},
		async copy(id){const m=get(id);data.push({...m,id:crypto.randomUUID(),title:`${w.copyName} ${m.title}`,used:Date.now(),state:m.state==="unfinished"?"unfinished":"asleep"});keep()},
		async remove(id){data=data.filter(v=>v.id!==id);keep()},
		async save(id){
			if(await question(w.previewSave,w.previewSaveText,w.download)===null)return
			const url=URL.createObjectURL(new Blob([JSON.stringify(get(id),null,2)],{type:"application/json"}))
			const a=document.createElement("a")
			a.href=url;a.download="bunix-example.json";a.click()
			setTimeout(()=>URL.revokeObjectURL(url),2000)
		},
		async importFile(){if(await question(w.import,w.previewImport,w.handoff)!==null)location.assign("https://bunix.ajam.dev/")}
	}
}
