import test from 'node:test';
import assert from 'node:assert/strict';
import { phoneCase, showCode } from '../shared/phone-address.ts';

const each = (protocol: string, hosts: string[], expected: string) => {
  for (const host of hosts) assert.equal(phoneCase(protocol, host), expected, `${protocol}//${host}`);
};

test('phone address: an address only this computer can open, over http or https', () => {
  const hosts = ['127.0.0.1', '127.5.5.5', 'localhost', 'LOCALHOST', 'localhost.', 'app.localhost', '::1', '[::1]'];
  each('http:', hosts, 'this-computer');
  each('https:', hosts, 'this-computer');
});

test('phone address: plain http on a home network', () => {
  each('http:', ['192.168.1.20', '10.0.0.5', '172.16.0.1', '172.31.255.255', '169.254.3.4', 'fd12::1', '[fd12::1]', '[fc00::2]', '[fe80::1]', '[febf::1]',
    'kaiju.local', 'nas.lan', 'planner.home.arpa'], 'home-http');
});

test('phone address: any other plain http address', () => {
  each('http:', ['172.32.0.1', '172.15.0.1', '8.8.8.8', '193.168.1.1', 'planner.example.com', 'local.example.com', 'kaiju', '[2001:db8::1]', '[fec0::1]',
    '10.example.com', '127.example.com', 'fd.example.com'], 'other-http');
});

test('phone address: https anywhere else is https', () => {
  each('https:', ['192.168.1.20', '8.8.8.8', 'planner.example.com', 'kaiju.local', '[fd12::1]'], 'https');
});

test('phone address: no code in the installed app or on a phone, but still on a desk tablet or a narrow window', () => {
  const at = (narrow: boolean, coarse: boolean, standalone = false) => showCode({ narrow, coarse, standalone });
  assert.equal(at(false, false, true), false);
  assert.equal(at(true, true), false);
  assert.equal(at(false, true), true);
  assert.equal(at(true, false), true);
  assert.equal(at(false, false), true);
});
