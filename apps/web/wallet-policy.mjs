import { termsDocument, TERMS_VERSION } from './terms.mjs';

export const PRIVACY_VERSION=1;
export const privacySections=[
  ['Wallet signatures','When you connect, Elpida saves the wallet address, network, signed message, signature, acceptance time and document versions to record your agreement. The service can report whether a wallet has signed the current documents. Signed messages and signatures are stored privately, separately from analytics.'],
  ['Public profiles','Anyone can view your wallet’s generated name, public username, follows and indexed activity. The same address has the same name across supported networks. A username can be changed or removed. Signed profile changes are recorded privately.'],
  ['Essential storage','Your browser remembers your network, theme, wallet choice, watchlist, chart settings and cookie preferences. A short-lived cookie protects uploads. Operators use a sign-in cookie.'],
  ['Optional analytics','If allowed, page views, token and network, referral source, country and device type are linked by a random browser ID for 90 days. Wallet addresses and IP addresses are not stored with analytics. Turning analytics off deletes the browser ID.'],
  ['Other services','Transactions are public on the blockchain. Hosting, wallet and network providers can see network requests. If you choose hosted generation in Launch Studio, your brief and API credential go directly to OpenRouter. Elpida does not store that credential.'],
  ['Records and requests','Agreement and profile records remain on the service until removed by its operators. Removing a public username does not erase old signatures or blockchain history. Contact @elpidadotfun on X with questions or requests about stored data.']
];
export function policyText(mainnet,restricted){
  return JSON.stringify({terms:termsDocument({mainnet,restricted}),privacyVersion:PRIVACY_VERSION,privacySections});
}
export function signingText({action,wallet,network,chainId,origin,nonce,issued,expires,value,digest}){
  const intent={
    agree:'I agree to the Elpida Terms of Use and Privacy Policy. I confirm I am not a Restricted Person under section 4.',
    username:value?'Set my public Elpida username to @'+value+'.':'Remove my public Elpida username.',
    x:value?'Publish a link to https://x.com/'+value+' on my public Elpida profile.':'Remove the X link from my public Elpida profile.',
    follow:'Publicly follow wallet '+value+'.',
    unfollow:'Stop following wallet '+value+'.'
  }[action];
  if(!intent)throw Error('Unknown signing action.');
  return ['Elpida · '+(action==='agree'?'Wallet agreement':'Public profile'),intent,
    'This message does not authorize a transaction, approval or transfer.',
    'Site: '+origin,'Wallet: '+wallet,'Network: '+network+(chainId?' ('+chainId+')':''),
    'Action: '+action,'Terms v'+TERMS_VERSION+': '+origin+'/#/terms',
    'Privacy v'+PRIVACY_VERSION+': '+origin+'/#/docs/privacy','Documents SHA-256: '+digest,
    'Nonce: '+nonce,'Issued: '+new Date(issued).toISOString(),'Expires: '+new Date(expires).toISOString()].join('\n');
}
