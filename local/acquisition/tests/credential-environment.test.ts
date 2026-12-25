import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import './helpers.ts';
import {credentialChildEnvironment} from '../p1/historical-provider.ts';

test('DPAPI child uses native Windows PowerShell modules rather than incompatible bundled PowerShell 7 modules',()=>{
 const environment={SystemRoot:'C:\\Windows',PSModulePath:'C:\\bundled-powershell7\\Modules;C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',TEMP:'D:\\TRACE\\tmp',TMP:'D:\\TRACE\\tmp',TRACE_LOCAL_DATA_ROOT:'D:\\TRACE\\local-acquisition'};
 const before=JSON.stringify(environment),child=credentialChildEnvironment(environment);
 assert.equal(child.PSModulePath,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules');assert.equal(child.TEMP,environment.TEMP);assert.equal(child.TMP,environment.TMP);assert.equal(child.TRACE_LOCAL_DATA_ROOT,environment.TRACE_LOCAL_DATA_ROOT);assert.equal(JSON.stringify(environment),before);
});
test('case-insensitive duplicate module variables cannot override the scoped native module path',()=>{
 const child=credentialChildEnvironment({SYSTEMROOT:'C:\\Windows',PSMODULEPATH:'incompatible',psmodulepath:'also-incompatible'});
 assert.deepEqual(Object.keys(child).filter(k=>k.toLowerCase()==='psmodulepath'),['PSModulePath']);assert.ok(!child.PSModulePath!.includes('incompatible'));
});
test('missing or nonlocal Windows runtime fails closed before spawning a credential child',()=>{
 for(const environment of [{},{SystemRoot:'relative'},{SystemRoot:'\\\\server\\Windows'}])assert.throws(()=>credentialChildEnvironment(environment),/runtime unavailable/);
});
test('private reader retains redirected pipe, current-user DPAPI/ACL protections and unchanged execution policy',()=>{
 const provider=readFileSync(new URL('../p1/historical-provider.ts',import.meta.url),'utf8'),credential=readFileSync(new URL('../p1/credential.ps1',import.meta.url),'utf8');
 assert.ok(provider.includes("stdio:['ignore','pipe','pipe']"));assert.ok(provider.includes('env:credentialChildEnvironment()'));assert.ok(!provider.includes('ExecutionPolicy'));assert.ok(!credential.includes('Set-ExecutionPolicy'));assert.ok(credential.includes('[Console]::IsOutputRedirected'));assert.ok(credential.includes('AreAccessRulesProtected'));
});
