// Run with MOBILE pointing at an exact checkout with frozen dependencies installed.
import {strict as assert} from 'node:assert'
const {fetchDocPage} = await import(`${process.env.MOBILE}/src/read/load.ts`)
const {openSite} = await import(`${process.env.MOBILE}/src/read/open-site.ts`)
const record = 'z6MkpVa5nMUR5ZaUEyV1SE48KTNbwTuHRd83RwLgMKc4nGU3/z6KmsxQDfzDCeW'
const address = `https://hyper.media/hm/${record}`
const resource = (await (await fetch(`https://hyper.media/api/Resource?${new URLSearchParams({id:'hm://'+record})}`)).json()).json
assert.equal(resource.type,'comment'); assert.equal(resource.comment.id,record)
const words = 'Starting US-READ-14: first build a typed URL fixture matrix'; assert.ok(resource.comment.content[0].block.text.startsWith(words))
const submitted = openSite(address); assert.equal(submitted.error,''); const page = await fetchDocPage('https://configured.invalid',submitted.url)
console.log(JSON.stringify({address,resource:resource.type,targetPath:resource.comment.targetPath,readerError:page.error,restoredAddress:page.shareUrl===address},null,2)); assert.equal(page.shareUrl,address); assert.equal(page.error,''); assert.ok(JSON.stringify(page).includes(words))
