import { termsDocument, TERMS_VERSION, PLACEHOLDERS } from './terms.mjs';

export const PRIVACY_VERSION=2;
export const privacySections=[
  ['Wallet signatures','When you connect, Elpida saves the wallet address, network, signed message, signature, acceptance time and document versions to record your agreement. The service can report whether a wallet has signed the current documents. Signed messages and signatures are stored privately, separately from analytics.'],
  ['Public profiles','Anyone can view your wallet’s generated name, public username, follows and indexed activity. The same address has the same name across supported networks. A username can be changed or removed. Signed profile changes are recorded privately.'],
  ['Essential storage','Your browser remembers your network, theme, wallet choice, watchlist, chart settings and cookie preferences. A short-lived cookie protects uploads. Operators use a sign-in cookie.'],
  ['Optional analytics','If allowed, page views, token and network, referral source, country and device type are linked by a random browser ID for 90 days. Wallet addresses and IP addresses are not stored with analytics. Turning analytics off deletes the browser ID.'],
  ['Other services','Transactions are public on the blockchain. Hosting, wallet and network providers can see network requests. If you choose hosted generation in Launch Studio, your brief and API credential go directly to OpenRouter. Elpida does not store that credential.'],
  ['Records and requests','Agreement and profile records remain on the service until removed by its operators. Removing a public username does not erase old signatures or blockchain history. Questions or requests about stored data: email '+PLACEHOLDERS.email+' or message @elpidadotfun on X. Elpida is operated by '+PLACEHOLDERS.entity+', '+PLACEHOLDERS.country+'.'],
  // The Telegram and Discord bots (21 Dec 2026): apps/bots/core/store.mjs is what they keep.
  ['Telegram and Discord bots: what is stored','If you use the bots, Elpida stores your Telegram or Discord user ID; the addresses and names of your bot wallets and their private keys, encrypted with a separate key that is not stored with them; your authenticator secret, also encrypted, and your bot settings; and a history of what you did through the bots: launches, trades, transfers, splits, burns and locks, with the networks, tokens, amounts, wallets and transaction hashes. It does not store your Telegram or Discord username, profile or other messages. On Telegram, a message containing a key you import is deleted from the chat as soon as the bot reads it; on Discord, keys are entered in a private form.'],
  ['Telegram and Discord bots: why','To run the bots: sign the transactions you confirm, show your wallets, balances, launches and profit, check your authenticator code, limit abuse, investigate problems you report, and meet our legal obligations. We do not sell this data or use it for advertising. A token you launch, including its name, logo and links, is published on the blockchain and on IPFS, and is public.'],
  ['Telegram and Discord bots: how long','We keep it while you use the bots and until you ask us to delete it. Removing a wallet from your list in the bot hides it but keeps its encrypted key, so that importing it again brings it back; ask us if you want it deleted. Encrypted copies are also kept on Elpida’s standby server and in encrypted backups, which are replaced on a rolling basis and are gone about three months after deletion. Transactions on a blockchain are public and permanent and cannot be deleted by anyone.'],
  ['Telegram and Discord bots: deletion','To ask for your bot data to be deleted, email '+PLACEHOLDERS.email+' with your Telegram or Discord user ID and one of your bot wallet addresses. We will confirm the request comes from you, for example through the bot, before deleting anything. Export the keys of any wallet you still use first: once its key is deleted, Elpida can no longer sign for that wallet, and whatever it holds can be reached only with a key you exported. We may keep records the law requires us to keep.'],
  ['Telegram and Discord bots: other services','Telegram and Discord carry your messages to and from the bots under their own privacy policies. Network and RPC providers see the transactions the bots send, and everything sent on a blockchain is public.']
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
