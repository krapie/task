import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canMove, jobFromInput, kstDate, pushFor, sameBooking, seriesPlan, seriesPush } from '../server/reservations.js'

const DOMAINS = ['catchtable.co.kr', 'catchtable.net', 'naver.com']
const base = { shop_name: '고디바 롯데월드몰점', shop_url: 'https://app.catchtable.co.kr/ct/shop/godiva_lotteworldmall', party: 1, slots: ['10:30', '16:30', '12:30'], open_time: '09:00' }
const at = (s) => new Date(s) // KST 08:00 on 2026-11-19 = 2026-11-18T23:00:00Z

test('a job: slots are tried latest first, the day defaults to the next opening, fire_at is KST', () => {
  const j = jobFromInput(base, DOMAINS, at('2026-11-18T23:00:00Z'))
  assert.deepEqual(j.slots, ['16:30', '12:30', '10:30'])
  assert.equal(j.date, '2026-11-19')
  assert.equal(j.fire_at, '2026-11-19T00:00:00.000Z') // 09:00 KST
  assert.equal(j.mode, 'live')
  // after today's opening (+ the window) the next one is tomorrow's
  assert.equal(jobFromInput(base, DOMAINS, at('2026-11-19T01:00:00Z')).date, '2026-11-20') // 10:00 KST, 60 min after the opening
  // within the window of today's opening: still today
  assert.equal(jobFromInput(base, DOMAINS, at('2026-11-19T00:05:00Z')).date, '2026-11-19')
})

test('only a listed Catch Table address, a small party, real times', () => {
  const now = at('2026-11-18T23:00:00Z')
  assert.throws(() => jobFromInput({ ...base, shop_url: 'http://app.catchtable.co.kr/x' }, DOMAINS, now), /https/)
  assert.throws(() => jobFromInput({ ...base, shop_url: 'https://www.naver.com/' }, DOMAINS, now), /Catch Table and Naver/)
  assert.throws(() => jobFromInput({ ...base, shop_url: 'https://app.catchtable.co.kr/x' }, ['naver.com'], now), /site list/)
  assert.throws(() => jobFromInput({ ...base, shop_url: 'https://catchtable.co.kr.evil.example/x' }, DOMAINS, now), /site list/)
  assert.throws(() => jobFromInput({ ...base, party: 0 }, DOMAINS, now), /party/)
  assert.throws(() => jobFromInput({ ...base, party: 7 }, DOMAINS, now), /party/)
  assert.throws(() => jobFromInput({ ...base, slots: [] }, DOMAINS, now), /slots/)
  assert.throws(() => jobFromInput({ ...base, slots: ['25:00'] }, DOMAINS, now), /slots/)
  assert.throws(() => jobFromInput({ ...base, open_time: '9am' }, DOMAINS, now), /open_time/)
  assert.throws(() => jobFromInput({ ...base, shop_name: '' }, DOMAINS, now), /shop_name/)
})

test('a past opening and a far one are refused; dry_run is a mode', () => {
  const now = at('2026-11-19T02:00:00Z') // 11:00 KST
  assert.throws(() => jobFromInput({ ...base, date: '2026-11-19' }, DOMAINS, now), /already passed/)
  assert.throws(() => jobFromInput({ ...base, date: '2026-11-25' }, DOMAINS, now), /3 days/)
  assert.throws(() => jobFromInput({ ...base, date: '2026-13-40' }, DOMAINS, now), /calendar|YYYY/)
  assert.equal(jobFromInput({ ...base, mode: 'dry_run' }, DOMAINS, now).mode, 'dry_run')
  assert.equal(jobFromInput({ ...base, mode: 'anything' }, DOMAINS, now).mode, 'live')
})

test('state changes only forward', () => {
  assert.ok(canMove('scheduled', 'preparing') && canMove('preparing', 'running') && canMove('running', 'succeeded'))
  assert.ok(canMove('scheduled', 'cancelled') && canMove('running', 'dry_run_done'))
  assert.ok(!canMove('succeeded', 'running') && !canMove('cancelled', 'scheduled') && !canMove('scheduled', 'succeeded') && !canMove('failed', 'running'))
})

test('the owner is told how a job ended', () => {
  const job = { shop_name: '고디바 롯데월드몰점', date: '2026-11-19', open_time: '09:00', party: 1, result: { time: '16:30', booking_number: '1411125955', detail: 'sold out' } }
  assert.match(pushFor(job, 'succeeded').title, /예약 완료/)
  assert.match(pushFor(job, 'succeeded').body, /16:30.*1411125955/)
  assert.match(pushFor(job, 'failed').body, /sold out/)
  assert.match(pushFor(job, 'expired').body, /09:00/)
  assert.equal(pushFor(job, 'preparing'), null)
  assert.equal(kstDate(at('2026-11-18T16:00:00Z')), '2026-11-19')
})

test('seriesPlan: today\'s job until its window passes, then tomorrow\'s; once per day; stops on success or after the last day', () => {
  const s = { open_time: '09:00', ends_on: '2026-11-30', last_date: null, shop_name: '고디바' }
  const at = (kst) => new Date(`${kst}+09:00`)
  assert.deepEqual(seriesPlan(s, [], at('2026-11-25T02:00:00')), { action: 'create', date: '2026-11-25' })
  assert.deepEqual(seriesPlan({ ...s, last_date: '2026-11-25' }, [], at('2026-11-25T02:00:00')), { action: 'wait' }, 'made already')
  assert.deepEqual(seriesPlan({ ...s, last_date: '2026-11-25' }, [], at('2026-11-25T09:19:00')), { action: 'wait' }, 'inside the window of today')
  assert.deepEqual(seriesPlan({ ...s, last_date: '2026-11-25' }, [], at('2026-11-25T09:21:00')), { action: 'create', date: '2026-11-26' }, 'the window passed: tomorrow')
  assert.deepEqual(seriesPlan(s, [{ date: '2026-11-24', state: 'failed' }, { date: '2026-11-25', state: 'succeeded' }], at('2026-11-26T01:00:00')), { action: 'done' })
  assert.deepEqual(seriesPlan({ ...s, last_date: '2026-11-30' }, [], at('2026-11-30T09:30:00')), { action: 'ended' }, 'tomorrow is past the last day')
  assert.deepEqual(seriesPlan(s, [], at('2026-12-01T01:00:00')), { action: 'ended' })
})

test('seriesPush words the end of a series', () => {
  const s = { shop_name: '고디바', ends_on: '2026-12-08' }
  assert.match(seriesPush(s, 'done').title, /완료/)
  assert.match(seriesPush(s, 'ended').body, /2026-12-08/)
  assert.equal(seriesPush(s, 'paused', 'that site is not in the browser\'s site list').body, 'that site is not in the browser\'s site list')
  assert.equal(seriesPush(s, 'whatever'), null)
})

const ITEM = 'https://m.booking.naver.com/booking/13/bizes/1523139/items/7531097'
const naver = { shop_name: '노오 룸', shop_url: ITEM, open_time: '21:00', product: '시그니처 이미지 컨설팅', max_amount_krw: 550_000 }
const NOW = at('2026-12-08T10:00:00Z')

test('a Naver job: the day is the opening day, the amount and the product are on the card', () => {
  const j = jobFromInput({ ...naver, fallback_urls: ['https://m.booking.naver.com/booking/13/bizes/1523139/items/7575706'] }, DOMAINS, NOW)
  assert.equal(j.date, '2026-12-08')
  assert.equal(j.fire_at, '2026-12-08T12:00:00.000Z')
  assert.equal(j.party, 1)
  assert.deepEqual(j.slots, [])
  assert.equal(j.options.max_amount_krw, 550_000)
  assert.equal(j.options.fallback_urls.length, 1)
  assert.equal(jobFromInput({ ...naver, mode: 'live_force' }, DOMAINS, NOW).mode, 'live')
})

test('a Naver job is refused without a limit, with another shop, or off the item page', () => {
  const bad = (over, re) => assert.throws(() => jobFromInput({ ...naver, ...over }, DOMAINS, NOW), re)
  bad({ max_amount_krw: undefined }, /max_amount_krw/)
  bad({ max_amount_krw: 2_000_000 }, /max_amount_krw/)
  bad({ max_amount_krw: '550000' }, /max_amount_krw/)
  bad({ product: '' }, /product/)
  bad({ shop_url: 'https://m.booking.naver.com/booking/13/bizes/1523139' }, /item page/)
  bad({ shop_url: 'https://map.naver.com/p/entry/place/1' }, /Catch Table and Naver/)
  bad({ fallback_urls: ['https://m.booking.naver.com/booking/13/bizes/999/items/1'] }, /same shop/)
  bad({ date: '2027-01-30' }, /14 days/)
  bad({ from_date: '2027-02-01', to_date: '2027-01-01' }, /before/)
})

test('a run that hands over to the owner ends the job and says so', () => {
  assert.ok(canMove('running', 'needs_owner'))
  assert.match(pushFor({ shop_name: '노오 룸', result: { detail: 'pay yourself' } }, 'needs_owner').title, /마무리/)
})

test('one waiting Naver job per shop; the push names the booked day; one person', () => {
  const a = { shop_url: ITEM, date: '2026-12-08' }
  assert.ok(sameBooking(a, { shop_url: `${ITEM}?theme=place`, date: '2026-12-08' }))
  assert.ok(sameBooking(a, { shop_url: 'https://m.booking.naver.com/booking/13/bizes/1523139/items/7575706', date: '2026-12-08' }))
  assert.ok(sameBooking(a, { shop_url: ITEM, date: '2026-12-09' }))
  assert.ok(!sameBooking(a, { shop_url: ITEM.replace('1523139', '999'), date: '2026-12-08' }))
  assert.ok(!sameBooking({ shop_url: base.shop_url, date: '2026-12-08' }, { shop_url: base.shop_url, date: '2026-12-09' }))
  assert.throws(() => jobFromInput({ ...naver, party: 2 }, DOMAINS, NOW), /one person/)
  assert.match(pushFor({ shop_name: '노오 룸', date: '2026-12-08', party: 1, options: { max_amount_krw: 1 }, result: { date: '2027-01-08', time: '18:00' } }, 'succeeded').body, /^2027-01-08 18:00/)
})

// ── a reservation watch (2026-12-20) ──
import { WATCH_COOLDOWN_MS, WATCH_MAX_DATES, lostRaceDetail, hitsIn, holdJobFrom, holdPush, mayOffer, urlOnDomains, watchFromInput } from '../server/reservations.js'

const WNOW = new Date('2026-12-20T03:00:00Z') // 12:00 KST
const ctDomains = ['catchtable.co.kr']
const wbody = { shop_name: '딘타이펑 롯데월드몰점', shop_url: 'https://app.catchtable.co.kr/ct/shop/dintaipeong_lwm?personCount=1&date=261224', party: 2, dates: ['2026-12-26', '2026-12-24'], from_time: '18:00', to_time: '20:30' }

test('watchFromInput: a Catch Table shop, sorted days, the address cleaned, an end date', () => {
  const w = watchFromInput(wbody, ctDomains, WNOW)
  assert.equal(w.shop_url, 'https://app.catchtable.co.kr/ct/shop/dintaipeong_lwm')
  assert.deepEqual(w.dates, ['2026-12-24', '2026-12-26'])
  assert.equal(w.expires_on, '2026-12-26')
  assert.equal(w.mode, 'live')
  assert.equal(watchFromInput({ ...wbody, mode: 'dry_run' }, ctDomains, WNOW).mode, 'dry_run')
})

test('watchFromInput: refuses what is outside the limits', () => {
  const bad = (patch, re) => assert.throws(() => watchFromInput({ ...wbody, ...patch }, ctDomains, WNOW), re)
  bad({ shop_url: 'https://app.catchtable.co.kr/ct/search' }, /shop page/)
  bad({ shop_url: 'http://app.catchtable.co.kr/ct/shop/x' }, /https/)
  bad({ shop_url: 'https://example.com/ct/shop/x' }, /site list/)
  bad({ party: 7 }, /party/)
  bad({ dates: [] }, /dates/)
  bad({ dates: Array.from({ length: WATCH_MAX_DATES + 1 }, (_, i) => `2026-12-${String(21 + i).padStart(2, '0')}`) }, /dates/)
  bad({ dates: ['2026-12-19'] }, /past/)
  bad({ dates: ['2026-12-31', '2027-03-01'] }, /ahead/)
  bad({ dates: ['2026-02-30'] }, /calendar day/)
  bad({ from_time: '25:00' }, /HH:MM/)
  bad({ from_time: '21:00', to_time: '20:00' }, /before/)
  assert.throws(() => watchFromInput(wbody, ['naver.com'], WNOW), /site list/)
})

test('watchFromInput: a watch ends at its last day, at most 14 days from now', () => {
  assert.equal(watchFromInput({ ...wbody, dates: ['2027-01-20'] }, ctDomains, WNOW).expires_on, '2027-01-03')
})

test('hitsIn: only enabled slots inside the time window', () => {
  const labelTime = (l) => ({ '오후 6:00': '18:00', '오후 7:00': '19:00', '오후 9:00': '21:00' })[l] ?? null
  const slots = [{ label: '오후 6:00', enabled: false }, { label: '오후 7:00', enabled: true }, { label: '오후 9:00', enabled: true }, { label: '??', enabled: true }]
  assert.deepEqual(hitsIn({ from_time: '18:00', to_time: '20:30' }, '2026-12-24', slots, labelTime), ['19:00'])
})

test('mayOffer: the same day and time is not offered again within the cooldown', () => {
  const now = Date.parse('2026-12-20T03:00:00Z')
  const notified = { '2026-12-24 19:00': new Date(now - 10 * 60_000).toISOString() }
  assert.equal(mayOffer(notified, '2026-12-24', '19:00', now), false)
  assert.equal(mayOffer(notified, '2026-12-24', '19:30', now), true)
  assert.equal(mayOffer(notified, '2026-12-24', '19:00', now + WATCH_COOLDOWN_MS), true)
  assert.equal(mayOffer({}, '2026-12-24', '19:00', now), true)
})

test('holdJobFrom: starts now, one slot, a hold, the watch\'s mode; the push names the minutes left', () => {
  const w = { id: 'w1', ...watchFromInput(wbody, ctDomains, WNOW) }
  const j = holdJobFrom(w, '2026-12-24', '19:00', WNOW)
  assert.equal(j.fire_at, WNOW.toISOString())
  assert.equal(j.open_time, '12:00')
  assert.deepEqual(j.slots, ['19:00'])
  assert.deepEqual(j.options, { hold: true, watch_id: 'w1' })
  assert.equal(j.mode, 'live')
  const p = holdPush({ shop_name: j.shop_name, date: j.date, slots: j.slots, party: j.party }, Date.now() + 5 * 60_000)
  assert.match(p.body, /12\/24 19:00 2명 · 5분/)
})

test('urlOnDomains: https on a listed site only', () => {
  assert.equal(urlOnDomains('https://app.catchtable.co.kr/ct/shop/x', ctDomains), true)
  assert.equal(urlOnDomains('http://app.catchtable.co.kr/ct/shop/x', ctDomains), false)
  assert.equal(urlOnDomains('https://evil.com/', ctDomains), false)
})

test('lostRaceDetail: someone else was faster or the shop queued; other failures are not a race', () => {
  assert.equal(lostRaceDetail('the table could not be held: every approved slot was taken'), true)
  assert.equal(lostRaceDetail('the table could not be held: the shop shows no slot to book (sold out, or no online reservation that day)'), true)
  assert.equal(lostRaceDetail('the table could not be held: no approved slot button appeared'), true)
  assert.equal(lostRaceDetail('the table could not be held: no reserve button after the slot'), false)
  assert.equal(lostRaceDetail('the table could not be held: the page is set to "내일 (토) · 1명", not 2 people'), false)
  assert.equal(lostRaceDetail(undefined), false)
})
