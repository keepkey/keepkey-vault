import { afterAll, expect, mock, test } from 'bun:test'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<html><body><main></main></body></html>',{url:'http://localhost/'})
for (const key of ['window','document','navigator','HTMLElement','HTMLTextAreaElement','Event','MouseEvent','Node']) {
  Object.defineProperty(globalThis,key,{configurable:true,value:key==='window'?dom.window:(dom.window as any)[key]})
}
dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true}
dom.window.HTMLDialogElement.prototype.close=function(){this.open=false}
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true
const React = await import('react')
const {act,createElement} = React
mock.module('@chakra-ui/react',()=>({
  Button:({children,disabled,onClick}:any)=>createElement('button',{disabled,onClick},children),
  Flex:({children}:any)=>createElement('div',{},children),
  Text:({children}:any)=>createElement('p',{},children),
}))
mock.module('react-i18next',()=>({useTranslation:()=>({t:(key:string,opts:any)=>opts?.defaultValue||key})}))
const requests:string[]=[]
let delayNext=false,release:undefined|(()=>void)
mock.module('../src/mainview/lib/rpc',()=>({rpcRequest:async(method:string,params:any)=>{
  requests.push(JSON.stringify({method,params}))
  if (method==='saveSupportReport') throw new Error('disk unavailable')
  if (method==='getSupportReport') {
    if(delayNext){delayNext=false;await new Promise<void>(resolve=>{release=resolve})}
    return {text:params.includeLabel?'label included':'label excluded',json:{state:'needs_pin'}}
  }
}}))
Object.defineProperty(dom.window.navigator,'clipboard',{value:{writeText:async()=>{throw new Error('clipboard unavailable')}}})
const {createRoot}=await import('react-dom/client')
const {SupportDialogHost}=await import('../src/mainview/components/SupportDialog')
const root=createRoot(document.querySelector('main')!)
afterAll(async()=>{await act(async()=>root.unmount());dom.window.close()})
const sleep=()=>new Promise(resolve=>setTimeout(resolve,120))
const button=(name:string)=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===name)!

test('shortcut, failed shares, out-of-order previews and recovery-word blocking',async()=>{
  await act(async()=>root.render(<SupportDialogHost/>))
  await act(async()=>{window.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'H',ctrlKey:true,shiftKey:true}))})
  expect(document.querySelector('dialog')?.open).toBe(true)
  // PIN and approval overlays listen on document/window even while another modal has focus.
  const {inSupportDialog} = await import('../src/mainview/lib/support-dialog')
  let backgroundCapture=0
  const capture=(e:KeyboardEvent)=>{if(!inSupportDialog(e)) backgroundCapture++}
  window.addEventListener('keydown',capture,true)
  const backgroundKeys:string[]=[]
  const behind=(e:Event)=>backgroundKeys.push((e as KeyboardEvent).key)
  window.addEventListener('keydown',behind)
  document.addEventListener('keyup',behind)
  for (const key of ['1','Enter','Escape','Tab']) {
    for (const type of ['keydown','keyup']) {
      const event=new dom.window.KeyboardEvent(type,{key,bubbles:true,cancelable:true})
      document.querySelector('textarea')!.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
  }
  window.removeEventListener('keydown',behind)
  document.removeEventListener('keyup',behind)
  expect(backgroundKeys).toEqual([])
  window.removeEventListener('keydown',capture,true)
  expect(backgroundCapture).toBe(0)
  await act(async()=>{await sleep()})
  expect(document.querySelector('pre')?.textContent).toBe('label excluded')
  for (const name of ['Copy report','Save to Downloads']) {
    await act(async()=>{button(name).click()})
    expect(document.querySelector('[role=status]')?.textContent).toBe('The action failed. Try again.')
  }
  const label=document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1]
  delayNext=true
  await act(async()=>{label.click()})
  expect(button('Copy report').disabled).toBe(true)
  await act(async()=>{await sleep()})
  await act(async()=>{label.click()})
  await act(async()=>{await sleep()})
  await act(async()=>{release?.()})
  expect(document.querySelector('pre')?.textContent).toBe('label excluded')
  const note=document.querySelector('textarea')!
  await act(async()=>{
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype,'value')!.set!.call(note,'abandon ability able')
    note.dispatchEvent(new dom.window.Event('input',{bubbles:true}))
  })
  expect(document.querySelector('[role=alert]')?.textContent).toBe('Remove recovery words before sharing.')
  expect(document.querySelector('pre')?.textContent).toBe('')
  for (const name of ['Copy report','Save to Downloads','Open support with report']) expect(button(name).disabled).toBe(true)
  await act(async()=>{await sleep()})
  expect(requests.join('')).not.toContain('abandon ability able')
  await act(async()=>{button('close').click()})
  expect(document.querySelector('dialog')).toBeNull()
})
