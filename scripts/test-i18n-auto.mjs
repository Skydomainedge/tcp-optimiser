import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../webroot/js/i18n.js',import.meta.url),'utf8').replace('export default I18N;','globalThis.I18N = I18N;');
function harness({saved=null,langs=['en-US'],language='en-US',storageThrows=false}={}){
 const store={tcp_lang:saved}, listeners={}; const win={addEventListener:(n,fn)=>listeners[n]=fn};
 const ctx=vm.createContext({localStorage:{getItem:()=>{if(storageThrows)throw Error();return store.tcp_lang??null},setItem:(k,v)=>{if(storageThrows)throw Error();store[k]=v}},navigator:{languages:langs,language},window:win,document:{documentElement:{},querySelectorAll:()=>[],dispatchEvent(){}},CustomEvent:class{}});
 vm.runInContext(source,ctx);return {i:ctx.I18N,store,listeners,ctx};
}
test('auto detects Chinese and defaults English for empty/English',()=>{assert.equal(harness({langs:['zh-CN']}).i.detectLanguage(),'zh');assert.equal(harness({langs:['zh-SG']}).i.detectLanguage(),'zh');assert.equal(harness({langs:['zh-Hans']}).i.detectLanguage(),'zh');assert.equal(harness({langs:['en-US']}).i.detectLanguage(),'en');assert.equal(harness({langs:[]}).i.detectLanguage(),'en')});
test('auto is default and invalid stored value is ignored',()=>{assert.equal(harness().i.readPreference(),'auto');assert.equal(harness({saved:'bogus'}).i.readPreference(),'auto')});
test('manual preferences override system and storage errors are safe',async()=>{const h=harness({saved:'en',langs:['zh-CN']});h.i.loadLang=async lang=>{h.i.currentLang=lang};await h.i.init();assert.equal(h.i.currentLang,'en');const bad=harness({storageThrows:true,langs:['zh-CN']});bad.i.loadLang=async lang=>{bad.i.currentLang=lang};await bad.i.init();await bad.i.switchTo('zh');assert.equal(bad.i.currentLang,'zh')});
test('languagechange follows only auto and does not bind twice',async()=>{const h=harness({langs:['en-US']});h.i.loadSource=async()=>{};h.i.loadLang=async lang=>{h.i.currentLang=lang};await h.i.init();await h.i.init();assert.equal(h.listeners.languagechange!=null,true);h.ctx.navigator.languages=['zh-CN'];await h.listeners.languagechange();await Promise.resolve();assert.equal(h.i.currentLang,'zh');await h.i.switchTo('en');h.ctx.navigator.languages=['zh-CN'];await h.listeners.languagechange();await Promise.resolve();assert.equal(h.i.currentLang,'en')});
