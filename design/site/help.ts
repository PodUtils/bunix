// SPDX-License-Identifier: 0BSD
import { en, faultKeys } from "./words.ts"
import type { Fault } from "./words.ts"

const w=en.ui
export type Context={view:string;page?:string;code?:Fault;network?:"off"|"down"|"none"|"on"}
export function attachHelp(trigger:HTMLElement, panel:HTMLElement, facts:()=>Context) {
	const title=document.createElement("h2")
	title.tabIndex=-1
	title.id=panel.id+"-title"
	panel.setAttribute("aria-labelledby",title.id)
	const text=document.createElement("p"), guide=document.createElement("a"), more=document.createElement("a"), close=document.createElement("button")
	more.href="/help/";more.textContent=w.allHelp;close.textContent=w.helpClose
	const controls=document.createElement("div")
	controls.className="controls"
	controls.append(guide,more,close)
	panel.replaceChildren(title,text,controls)
	trigger.setAttribute("aria-controls",panel.id)
	trigger.setAttribute("aria-expanded","false")
	function update(){
		const c=facts()
		let topic:readonly [string,string,string]=[w.work,w.workBody,"first-steps"]
		if(c.code && faultKeys.includes(c.code)){
			const f=en.faults[c.code]
			topic=[f[1],f[2],"faults/"+c.code]
		}else if(!navigator.onLine || c.network==="off")topic=[w.offlineTitle,w.offlineBody,"internet"]
		else if(c.network==="down"||c.network==="none")topic=[w.network,w.networkBody,"internet"]
		else if(c.view==="steps")topic=[w.starting,w.startingBody,"first-steps"]
		else if(c.page==="ready")topic=[w.ready,w.readyBody,"first-steps"]
		else if(c.page==="progress")topic=[w.paused,w.pausedBody,"saving"]
		else if(c.view==="setup"){
			const s=w.setupPages.find(v=>v[0]===c.page)??w.setupPages[0]
			topic=[s[1],s[2],c.page==="pc"?"keyboard":c.page==="features"?"programs":"first-steps"]
		}
		title.textContent=topic[0];text.textContent=topic[1]
		guide.href=`/help/${topic[2]}/`;guide.textContent=w.full
	}
	function hide(){panel.hidden=true;trigger.setAttribute("aria-expanded","false");trigger.focus()}
	function toggle(e:Event){
		e.preventDefault()
		if(!panel.hidden){hide();return}
		update();panel.hidden=false;trigger.setAttribute("aria-expanded","true");title.focus()
	}
	function key(e:KeyboardEvent){if(e.key==="Escape"){e.preventDefault();hide()}}
	trigger.addEventListener("click",toggle)
	close.onclick=hide
	panel.addEventListener("keydown",key)
	window.addEventListener("online",update);window.addEventListener("offline",update)
	return {update,dispose(){
		trigger.removeEventListener("click",toggle);panel.removeEventListener("keydown",key)
		window.removeEventListener("online",update);window.removeEventListener("offline",update)
		close.onclick=null;panel.hidden=true;trigger.setAttribute("aria-expanded","false")
	}}
}

export { searchHelp } from "./find.ts"
