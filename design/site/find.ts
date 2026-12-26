// SPDX-License-Identifier: 0BSD
export const searchWords = {
	search: "Search help", find: "Word or fault code", results: "Search results",
	noResults: "No matching pages. Try a shorter word, or use the contents below.",
	searchFailed: "Search could not load. Use the contents below.", clear: "Clear search",
} as const

interface Entry {title:string;url:string;body:string}
export function searchHelp(form:HTMLFormElement, index:string|URL="/search.json", root=new URL("/",location.href)){
	form.hidden=false
	const field=form.querySelector("input")!
	const clear=form.querySelector<HTMLButtonElement>("[type=reset]")!
	const results=document.getElementById("matches")!
	const status=document.getElementById("match-status")!
	let data:Promise<Entry[]>|undefined
	let serial=0
	async function search(){
		const n=++serial
		clear.hidden=field.value.length===0
		const query=field.value.toLowerCase().trim().replace(/[?!.]+$/, "").trimEnd()
		const tokens=query.split(/\s+/).filter(Boolean)
		results.replaceChildren();status.textContent=""
		if(!tokens.length)return
		try{
			data??=fetch(index).then(async r=>{if(!r.ok)throw Error();return r.json() as Promise<Entry[]>})
			const all=await data
			if(n!==serial)return
			const score=(e:Entry)=>tokens.reduce((v,t)=>v+(e.title.toLowerCase().includes(t)?4:0)+(e.url.includes(t)?2:0),0)
			const hits=all.filter(e=>tokens.every(t=>(e.title+" "+e.url+" "+e.body).toLowerCase().includes(t))).sort((a,b)=>{
				const exact=(e:Entry)=>e.url===`/help/faults/${query}/`
				return Number(exact(b))-Number(exact(a)) || score(b)-score(a)
			})
			status.textContent=hits.length?`${searchWords.results} (${hits.length})`:searchWords.noResults
			for(const e of hits){
				const li=document.createElement("li"),a=document.createElement("a")
				a.href=new URL(e.url.slice(1),root).href;a.textContent=e.title;li.append(a);results.append(li)
			}
		}catch{data=undefined;if(n===serial)status.textContent=searchWords.searchFailed}
	}
	form.onsubmit=e=>{e.preventDefault();void search()}
	field.oninput=()=>void search()
	if(field.value)void search()
	form.onreset=e=>{
		e.preventDefault()
		field.value=""
		void search()
		field.focus()
	}
}
