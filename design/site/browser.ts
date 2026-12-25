// SPDX-License-Identifier: 0BSD
import { attachHelp, searchHelp } from "./help.ts"
import { demoLibrary, escape, mountHome, photo } from "./home.ts"
import { en } from "./words.ts"

const w=en.ui
const body=document.body
const q=new URL(location.href).searchParams
const status=document.querySelector<HTMLElement>("#environment")
const appMode=matchMedia("(display-mode: standalone)")
function environment(){
	if(!status)return
	status.textContent=[appMode.matches?w.app:"",!navigator.onLine?w.offline:""].filter(Boolean).join(" ")
	status.hidden=!status.textContent
}
environment()
addEventListener("online",environment);addEventListener("offline",environment)
appMode.addEventListener("change",environment)
const root=document.querySelector<HTMLElement>("#library")
const fixture=body.dataset.fixture
if(root){
	const api=demoLibrary(fixture===undefined?undefined:Number(fixture))
	void mountHome(root,api,{back:fixture!=="1" && (location.pathname!=="/" || q.has("home") || q.has("import")) || q.has("home") || q.has("import"),requested:q.get("m")})
}
if(body.dataset.computer!==undefined){
	const api=demoLibrary()
	const m=(await api.list()).find(m=>m.id===q.get("m"))
	const info=document.getElementById("computer-name")!
	if(m){
		info.textContent=m.title
		document.getElementById("computer-screen")!.innerHTML=photo(m.system==="Alpine Linux"?"alpine":"desktop",w.preview)
		document.getElementById("computer-info")!.textContent=m.state==="running"?w.moved:w.workBody
	}else if(q.has("m")){
		const a=document.createElement("a")
		a.href="/help/faults/machine-gone/";a.textContent=en.faults["machine-gone"][1]
		info.replaceChildren(a)
	}
}
const trigger=document.querySelector<HTMLElement>("[data-panel-toggle]")
const panel=document.querySelector<HTMLElement>("#context-help")
if(trigger && panel){
	const help=attachHelp(trigger,panel,()=>({
		view:body.dataset.context??"machine",page:body.dataset.step,
		code:body.dataset.context==="problem"?"disk-full":undefined,
		network:body.dataset.context==="network"?"down":undefined
	}))
	if(body.dataset.panelOpen!==undefined){help.update();trigger.click()}
}
const search=document.querySelector<HTMLFormElement>("#search-help")
if(search)searchHelp(search)
if("serviceWorker" in navigator && body.hasAttribute("data-preview-site")){
	void navigator.serviceWorker.register("/preview-worker.js").catch(()=>{})
}
