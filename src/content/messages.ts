/** Text generation for employee emails, noise mail and manager messages. */
import { money } from '../core/money';
import { pick, type RngState } from '../core/rng';
import type { RosterEntry } from '../world/roster';

export interface Failing {
  label: string;
  stage: string;
  detail: string;
  internal: boolean;
}

const GREET = ['Hi IT,', 'Hey,', 'Hello,', 'Hi there,', 'Morning!', 'Hi team,'];
const SIGN = ['Thanks!', 'Thanks in advance.', 'Cheers,', 'Help please 🙏', 'Thank you!', 'Appreciate it,'];

/** Turn a list of failing checks into a plain-language complaint. */
export function complaint(r: RngState, who: RosterEntry, failing: Failing[], allFailing: boolean): { subject: string; body: string } {
  const stages = new Set(failing.map((f) => f.stage));
  const internalOnly = failing.every((f) => f.internal);
  const externalOnly = failing.every((f) => !f.internal);
  let subject: string;
  let body: string;
  if (stages.has('link')) {
    subject = pick(r, ['No network at my desk', 'Computer says no network', 'Network cable unplugged??', 'Lost connection completely']);
    body = pick(r, [
      "My computer suddenly says there's no network connection at all. The little network icon has a red X.",
      'Everything stopped working at once — Windows says the network cable is unplugged, but I haven\'t touched anything.',
      'My laptop/PC shows no network connection whatsoever. Restarting didn\'t help.',
    ]);
  } else if (stages.has('ip')) {
    subject = pick(r, ['"No Internet access" on my PC', 'Limited connectivity?', 'Network shows a weird address']);
    body = pick(r, [
      'Windows says "No Internet access" and nothing loads. A colleague had me run ipconfig and the address starts with 169.254 — no idea what that means.',
      'I\'m connected but it says limited connectivity. Nothing works, internal or external.',
      'Nothing loads. The network icon has a yellow warning triangle.',
    ]);
  } else if (stages.has('dns') && allFailing) {
    subject = pick(r, ['Websites say "server not found"', 'Nothing will load by name', 'Internet broken?']);
    body = pick(r, [
      'Every site I open says "This site can\'t be reached — server IP address could not be found". Teams is offline too.',
      'Browser says DNS_PROBE_FINISHED_NXDOMAIN for everything, including our internal tools.',
    ]);
  } else if (stages.has('quality') && failing.every((f) => f.stage === 'quality')) {
    subject = pick(r, ['Network is SO slow', 'Everything is crawling', 'Video calls keep freezing']);
    body = pick(r, [
      'Everything is painfully slow today. Pages half-load and my video call keeps freezing.',
      'Downloads crawl and calls drop every few minutes. Is something wrong with the network?',
      `It technically works but it's unusably slow — ${failing.map((f) => f.label).slice(0, 2).join(' and ')} take forever.`,
    ]);
  } else if (internalOnly) {
    subject = pick(r, [`Can't reach ${failing[0].label}`, 'Internal tools down?', `${failing[0].label} not working`]);
    body = `${failing.map((f) => f.label).join(', ')} ${failing.length > 1 ? "don't" : "doesn't"} work for me (${failing[0].stage === 'service' ? 'it says connection refused / service error' : 'it just times out'}). ${pick(r, ['The Internet and email are fine though.', 'External sites work.', 'Weirdly, Google works fine.'])}`;
  } else if (externalOnly) {
    subject = pick(r, ['No Internet', 'External sites not loading', 'Internet down?']);
    body = `I can't reach ${failing.map((f) => f.label).join(', ')}. ${pick(r, ['Our internal tools still work.', 'The wiki and other internal stuff load fine.', 'Internal sites are OK.'])}`;
  } else {
    subject = pick(r, ['Nothing works', 'Network problems', 'Can\'t work — network down']);
    body = `None of these work for me: ${failing.map((f) => f.label).join(', ')}. ${pick(r, ["I can't get anything done.", 'Please help, I have a deadline.', 'Is there an outage?'])}`;
  }
  return { subject, body: `${pick(r, GREET)}\n\n${body}\n\n${pick(r, SIGN)}\n${who.name.split(' ')[0]}\n${who.role}, ${who.dept} · desk ${who.desk}` };
}

export function thanks(r: RngState, who: RosterEntry): { subject: string; body: string } {
  return {
    subject: pick(r, ['Working again — thanks!', 'All good now', 'Fixed! 🎉', 'Back online']),
    body: `${pick(r, ['Hi,', 'Hey,'])}\n\n${pick(r, ["It's working again — whatever you did, thank you!", 'Everything is back to normal on my side. Thanks for the quick fix.', 'Back in business. Much appreciated!'])}\n\n${who.name.split(' ')[0]}`,
  };
}

export function printerComplaint(r: RngState, who: RosterEntry, printer: string): { subject: string; body: string } {
  return {
    subject: pick(r, ['Printer not printing', `${printer} ignoring my jobs`, 'Print jobs disappearing']),
    body: `${pick(r, GREET)}\n\nI sent something to ${printer} twice and nothing came out. ${pick(r, ['The queue just says "error".', 'It shows as printed on my side.', 'Other people seem to have the same problem.'])}\n\n${who.name.split(' ')[0]}`,
  };
}

export const NOISE: { from: string; subject: string; body: string }[] = [
  { from: 'People Ops', subject: 'Friday lunch: tacos 🌮', body: 'Reminder: team lunch is in the kitchen on Friday at 12:30. Vegetarian options available!' },
  { from: 'Facilities', subject: 'Fire alarm test Thursday 10:00', body: 'The fire alarm will be tested on Thursday at 10:00. No need to evacuate.' },
  { from: 'Security Awareness', subject: 'Phishing reminder', body: 'Reminder: never open unexpected attachments. Report suspicious mail to security@brightloop.example.' },
  { from: 'IT Vendors Weekly', subject: 'Webinar: Wi-Fi 7 for SMBs', body: 'Join our free webinar about Wi-Fi 7 deployments. (Marketing email — safe to archive.)' },
  { from: 'Finance', subject: 'Expense reports due Friday', body: 'Please submit all expense reports by Friday EOD.' },
  { from: 'Facilities', subject: 'Kitchen dishwasher', body: 'The kitchen dishwasher is being serviced this afternoon. Please be patient!' },
  { from: 'Engineering', subject: 'Demo day next week', body: 'Engineering demo day is next Wednesday at 16:00 in Atlas. All welcome.' },
  { from: 'People Ops', subject: 'Welcome our new hires', body: 'Please welcome the two new engineers starting this week. Say hi if you see them!' },
  { from: 'ISP Account Team', subject: 'Planned maintenance notice', body: 'Planned maintenance in your area next month, 02:00–04:00. Expected impact: none (redundant core).' },
];


interface StaffMessage {
  subject: string;
  body: string;
}

export const STAFF_CHAT: Record<'greeting' | 'life' | 'complaint', StaffMessage[]> = {
  greeting: [
    { subject: 'Morning from my desk', body: 'Hey! I walked past the NOC this morning and saw the lights on. Hope your shift goes well.' },
    { subject: 'Coffee before the stand-up?', body: 'I made a fresh pot in the kitchen. There should be enough left when you take a break.' },
    { subject: 'A quick hello', body: 'Morning. We usually only talk when something breaks. Thought I’d say hello while things are quiet.' },
    { subject: 'See you at lunch?', body: 'A few of us are taking lunch in the kitchen. Drop by if you’re free.' },
  ],
  life: [
    { subject: 'My first 5K', body: 'I finished my first 5K over the weekend. My legs are still sore, but I signed up for another one.' },
    { subject: 'The sourdough survived', body: 'I finally baked a loaf without burning the bottom. I left a few slices in the kitchen if you want one.' },
    { subject: 'My new commute', body: 'I tried taking the bus in today. I got here earlier and finished a chapter on the ride, so I might stick with the bus.' },
    { subject: 'A quiet weekend', body: 'I spent Sunday painting the spare room. Turns out picking the colour was easier than getting paint off my shoes.' },
    { subject: 'Found my missing headphones', body: 'They were in my gym bag the whole time. I spent half the weekend searching the flat.' },
  ],
  complaint: [
    { subject: 'Atlas was booked again', body: 'Someone booked Atlas for an hour and never turned up. We ended up taking our call from the kitchen.' },
    { subject: 'The kitchen mugs', body: 'Someone keeps leaving every clean mug in the meeting rooms. I’m bringing my own tomorrow.' },
    { subject: 'Calls on speaker', body: 'A teammate keeps taking calls on speaker next to my desk. I’m going to ask them to use a meeting room.' },
    { subject: 'The shared printer tray', body: 'Someone grabbed my printout with theirs again. I’ll collect mine as soon as the job finishes next time.' },
  ],
};

export const UPGRADE_LEADS: Partial<Record<string, StaffMessage & { upgradeId: string }>> = {
  'cable-degraded': { upgradeId: 'desk-spares', subject: 'Spare parts for the desks', body: 'I heard the desk link was dropping because of a bad cable. A repair kit with spare Cat6 leads would save us a trip for parts next time.' },
  'uplink-failure': { upgradeId: 'redundant-uplinks', subject: 'One link took out a whole area', body: 'We lost access together when that fiber link failed. Would a second uplink keep us working next time?' },
  'poe-budget': { upgradeId: 'poe-injectors', subject: 'Wi-Fi in the meeting rooms', body: 'We lost the meeting room Wi-Fi when the access point ran out of power. Could a separate power injector keep the access point online?' },
  'ap-interference': { upgradeId: 'ap-refresh', subject: 'Wi-Fi in the far corners', body: 'The call kept glitching on Wi-Fi. After checking for interference, could we also look at access points with better coverage?' },
  'backup-congestion': { upgradeId: 'backup-limit', subject: 'Calls slow during cloud backups', body: 'Our calls lagged when the cloud backup ran. Is there a way to cap the backup’s bandwidth so calls keep working?' },
  'isp-outage': { upgradeId: 'lte-backup', subject: 'A second route to the internet', body: 'When the provider went down, our local tools kept working but customer calls didn’t. Could a backup WAN keep those calls going?' },
  'isp-intermittent-loss': { upgradeId: 'isp-priority', subject: 'Provider fault keeps cutting calls', body: 'The line keeps dropping long enough to disconnect calls. If this keeps happening, priority support might get the provider onto the ticket sooner.' },
  'dns-service-down': { upgradeId: 'nms', subject: 'Finding outages sooner', body: 'We spent time asking around when sites stopped loading. Could monitoring flag a DNS failure before everyone starts sending tickets?' },
  'smb-crash': { upgradeId: 'nms', subject: 'Early warning for the file share', body: 'The file share stopped responding while we were trying to hand over work. Earlier monitoring would help us spot downtime sooner.' },
};

export function managerWelcome(startingBudget: number): { subject: string; body: string } {
  return {
    subject: 'Welcome aboard — your first day',
    body: `Hi,\n\nWelcome to Brightloop Software! You're our network engineer now — the office network, the NOC and everything plugged into it are yours.\n\nHow I'll judge things:\n• Keep productivity high. When the network breaks, people can't work, and that costs us money.\n• Fix the root cause, then verify it — closing tickets that aren't really fixed wastes everyone's time.\n• Keep me informed on big outages (use "Send status update" on an incident).\n• Spend the IT budget wisely. Good investments make your life easier.\n\nYou start with a budget of ${money(startingBudget)}. The weekday allowance arrives at 18:30. Completed tasks and resolved incidents also add to your budget.\n\nGood luck!\nDana Whitfield, COO`,
  };
}
