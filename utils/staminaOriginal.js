/** 体力卡当次立绘快照；仅按已成功发送的消息查找，不根据用户输入路径取文件。 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const shared = Symbol.for('xhh-TL.staminaOriginal.metadata.v1')
const metadata = globalThis[shared] ||= new WeakMap()
const unique = list => [...new Set(list)]
function log(error) { globalThis.logger?.warn?.('[xhh-TL][体力原图] ' + error.message) }
function imageType(bytes) {
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png'
  if (bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'jpeg'
  if (/^GIF8[79]a/.test(bytes.toString('ascii',0,6))) return 'gif'
  if (bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP') return 'webp'
  return ''
}
function scope(e) {
  const bot=String(e?.self_id ?? e?.bot?.uin ?? e?.bot?.self_id ?? '')
  if (!bot) return ''
  const channel=e?.channel_id ?? e?.channel?.id
  if (channel != null) return JSON.stringify([bot,'channel',String(e?.guild_id ?? ''),String(channel),e?.isDirect ? String(e?.user_id ?? '') : ''])
  if (e?.group_id != null) return JSON.stringify([bot,'group',String(e.group_id)])
  const peer=e?.user_id ?? e?.friend?.user_id
  return peer == null ? '' : JSON.stringify([bot,'private',String(peer)])
}
function aliases(value) {
  const out=[]
  function walk(v,depth=0) {
    if (v==null || depth>5) return
    if (Array.isArray(v)) { for (const item of v) walk(item,depth+1); return }
    if (typeof v==='string' || typeof v==='number') { if (String(v)) out.push('id:'+v); return }
    if (typeof v!=='object') return
    for (const key of ['message_id','id']) if (v[key]!=null) walk(v[key],depth+1)
    if (v.seq!=null && v.time!=null) out.push('seq:'+v.seq+':'+v.time)
    for (const key of ['data','ret']) if (v[key]!=null) walk(v[key],depth+1)
  }
  walk(value)
  return unique(out)
}
export function createStaminaOriginalStore(root) {
  const index=path.join(root,'index.json')
  function load() {
    try { return JSON.parse(fs.readFileSync(index,'utf8')) }
    catch(error) { if(error.code==='ENOENT') return {version:1,records:[]}; throw error }
  }
  function save(data) {
    fs.mkdirSync(root,{recursive:true})
    const tmp=index+'.tmp'
    fs.writeFileSync(tmp,JSON.stringify(data))
    fs.renameSync(tmp,index)
  }
  return {
    capture(source) {
      if (!source) return null
      try {
        const raw=String(source)
        if (/^(?:https?:|data:)/i.test(raw)) return null
        const file=raw.startsWith('file:') ? fileURLToPath(raw) : path.resolve(raw)
        const stat=fs.statSync(file)
        if (!stat.isFile() || stat.size>40*1024*1024) return null
        const bytes=fs.readFileSync(file),type=imageType(bytes)
        if (!type) return null
        const id=crypto.createHash('sha256').update(bytes).digest('hex')+'.'+type
        fs.mkdirSync(root,{recursive:true})
        const target=path.join(root,id)
        if (!fs.existsSync(target)) fs.writeFileSync(target,bytes,{flag:'wx'})
        return {id,file:target,dataUrl:'data:image/'+type+';base64,'+bytes.toString('base64')}
      } catch(error) { log(error); return null }
    },
    remember(e,message,receipt) {
      const portraits=staminaPortraits(message),keys=aliases(receipt),chat=scope(e)
      if (!portraits.length || !keys.length || !chat || receipt===false || receipt?.ok===false || receipt?.success===false) return
      try {
        const data=load()
        // 多张图片被协议拆成多个回执时不能把所有立绘绑定给每一条。
        const ids=unique((Array.isArray(receipt?.message_id)?receipt.message_id:Array.isArray(receipt)?receipt.flatMap(r=>r?.message_id||r?.id||[]):[]).map(String))
        const parts=Array.isArray(message)?message.filter(m=>staminaPortraits(m).length):[]
        if(ids.length>1 && parts.length>1) {
          log(new Error('多图拆分回执无法逐张核对，未保存歧义记录')); return
        } else data.records.push({scope:chat,keys,portraits})
        // 原图按内容去重，消息索引持久保留；不随机器人重启丢失。
        save(data)
      } catch(error) { log(error) }
    },
    find(e,reference) {
      const chat=scope(e),keys=aliases(reference)
      if (!chat || !keys.length) return null
      const record=load().records.reverse().find(r=>r.scope===chat && r.keys.some(k=>keys.includes(k)))
      if (!record) return null
      const files=record.portraits.filter(id=>/^[a-f0-9]{64}\.(png|jpeg|gif|webp)$/.test(id)).map(id=>path.join(root,id))
      return {files:files.filter(file=>fs.existsSync(file)),missing:files.some(file=>!fs.existsSync(file))}
    },
  }
}
export function staminaPortraits(message) {
  if (!message || typeof message!=='object') return []
  const attached=metadata.get(message) || []
  if (Array.isArray(message)) return unique([...attached,...message.flatMap(staminaPortraits)])
  return attached
}
export function bindStaminaPortraits(image,portraits) {
  if (image && typeof image==='object') metadata.set(image,unique(portraits.map(p=>typeof p==='string'?p:p?.id).filter(Boolean)))
  return image
}
export function staminaImage(image) {
  const seg=typeof globalThis.segment?.image==='function' ? globalThis.segment.image(image) : {type:'image',file:image}
  return bindStaminaPortraits(seg,staminaPortraits(image))
}
const store=createStaminaOriginalStore(fileURLToPath(new URL('../data/stamina-originals/',import.meta.url)))
export const captureStaminaPortrait=source=>store.capture(source)
export const rememberStaminaOriginal=(e,message,receipt)=>store.remember(e,message,receipt)
export async function findStaminaOriginal(e) {
  const references=[e?.source,e?.reply_id,e?.raw?.message_reference?.message_id,e?.raw_event?.d?.message_reference?.message_id,...(e?.message||[]).filter(m=>m?.type==='reply').map(m=>m.id ?? m.data?.id)]
  for(const ref of references) { const found=store.find(e,ref); if(found) return found }
  // QQBot 提供 getReply 解析 ref_msg_idx；普通协议也优先用宿主已有能力。
  if(typeof e?.getReply==='function') {
    try { const found=store.find(e,await e.getReply()); if(found) return found }
    catch(error) { globalThis.logger?.debug?.('[xhh-TL][体力原图] 引用解析失败：'+error.message) }
  }
  const source=e?.source, contact=e?.group || e?.friend
  if (source && typeof contact?.getChatHistory==='function') {
    const anchor=e?.group ? source.seq : source.time
    if (anchor!=null) {
      try {
        const history=await contact.getChatHistory(anchor,1)
        for(const item of Array.isArray(history)?history:[]) { const found=store.find(e,item); if(found) return found }
      } catch(error) { globalThis.logger?.debug?.('[xhh-TL][体力原图] 引用历史读取失败：'+error.message) }
    }
  }
  return null
}
