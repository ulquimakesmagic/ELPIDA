import test from 'node:test';
import assert from 'node:assert/strict';
import { publicOrigin, acceptsRequest } from '../apps/api/network-policy.mjs';

test('public origins accept Railway and explicit HTTPS domains, rejecting unsafe values', () => {
  assert.equal(publicOrigin({}), null);
  assert.equal(publicOrigin({RAILWAY_PUBLIC_DOMAIN:'elpida.up.railway.app'}), 'https://elpida.up.railway.app');
  assert.equal(publicOrigin({ELPIDA_PUBLIC_URL:'https://elpida.example/'}), 'https://elpida.example');
  for (const value of ['http://elpida.example','https://user:pass@elpida.example','https://elpida.example/api','https://elpida.example/?x=1','https://elpida.example/#x']) assert.throws(() => publicOrigin({ELPIDA_PUBLIC_URL:value}));
});

test('only configured origins and the isolated Railway healthcheck host are admitted', () => {
  const request = {host:'elpida.up.railway.app',origin:'https://elpida.up.railway.app',method:'POST',path:'/api/launch',port:3000,publicUrl:'https://elpida.up.railway.app'};
  assert.equal(acceptsRequest(request), true);
  assert.equal(acceptsRequest({...request,origin:'https://foreign.example'}), false);
  assert.equal(acceptsRequest({...request,host:'foreign.up.railway.app'}), false);
  assert.equal(acceptsRequest({...request,host:'localhost:3000',origin:'http://localhost:3000'}), true);
  const health = {...request,host:'healthcheck.railway.app',origin:undefined,method:'GET',path:'/health'};
  assert.equal(acceptsRequest(health), true);
  assert.equal(acceptsRequest({...health,path:'/api/config'}), false);
  assert.equal(acceptsRequest({...health,method:'POST'}), false);
});

test('staging proxy requires the exact allocation, forwarded hostname and matching browser origin', () => {
  const request = {
    host:'node.example:25453', stagingProxyHost:'node.example:25453', forwardedHost:'stage.example',
    method:'GET', path:'/health', port:25453, publicUrl:'https://stage.example'
  };
  assert.equal(acceptsRequest(request), true);
  assert.equal(acceptsRequest({...request, method:'POST', path:'/api/launch', origin:request.publicUrl}), true);
  for (const change of [
    {stagingProxyHost:undefined}, {host:'node.example:25454'}, {publicUrl:null},
    {forwardedHost:undefined}, {forwardedHost:'other.example'}, {forwardedHost:'stage.example, other.example'},
    {origin:'http://localhost:25453'}, {origin:'https://other.example'}, {origin:'null'}
  ]) assert.equal(acceptsRequest({...request,...change}), false);
});

test('standby separates the Altare transport from the canonical wallet origin', () => {
  const request = {
    host:'node.example:25453', stagingProxyHost:'node.example:25453', port:25453,
    standbyTransportHost:'stage.example', forwardedHost:'stage.example',
    method:'POST', path:'/api/launch', origin:'https://elpida.fun', publicUrl:'https://elpida.fun'
  };
  assert.equal(acceptsRequest(request), true);
  assert.equal(acceptsRequest({...request, method:'GET', path:'/ready', origin:undefined}), true);
  for (const change of [
    {standbyTransportHost:undefined}, {stagingProxyHost:undefined}, {forwardedHost:'elpida.fun'},
    {forwardedHost:'stage.example, other.example'}, {origin:'https://stage.example'}, {origin:'null'}
  ]) assert.equal(acceptsRequest({...request,...change}), false);
});
