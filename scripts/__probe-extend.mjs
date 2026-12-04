import { Context } from '@deepseek-ai/cordis'
const root = new Context()
root.provide('webServer', { register() {} })
console.log('root.get        ', Boolean(root.get('webServer')))
console.log('root.webServer  ', Boolean(root.webServer))
const child = root.extend()
console.log('child.get       ', Boolean(child.get('webServer')))
console.log('child.webServer ', Boolean(child.webServer))
let ran = 0
const stop = child.effect(() => { ran += 1; return () => {} })
console.log('child.effect ran', ran, 'disposer', typeof stop)
