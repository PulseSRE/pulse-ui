/** Alertmanager routing: parsing, credential masking, and Alertmanager's matching rules. */
import { describe, it, expect } from 'vitest';
import { maskUrl, parseLabels, parseMatcher, parseRoutingConfig, routeAlert } from '../alertRouting';

const CONFIG = `
global:
  resolve_timeout: 5m
route:
  receiver: default
  group_by: [namespace]
  group_wait: 30s
  routes:
    - matchers: ['alertname = "Watchdog"']
      receiver: watchdog
    - match:
        severity: critical
      receiver: pagerduty
      continue: true
      routes:
        - matchers: ['namespace=~"payments|shop"']
          receiver: payments-pager
    - match_re:
        severity: critical|warning
      receiver: slack
      mute_time_intervals: [weekends]
receivers:
  - name: default
  - name: watchdog
    webhook_configs:
      - url: https://watchdog.example.com/ping?token=abc123
  - name: pagerduty
    pagerduty_configs:
      - routing_key: <secret>
        service_key: abc
  - name: payments-pager
    pagerduty_configs:
      - routing_key: <secret>
  - name: slack
    slack_configs:
      - api_url: https://hooks.slack.com/services/T000/B000/XXXX
        channel: '#alerts'
        send_resolved: true
        http_config:
          bearer_token: hunter2
inhibit_rules:
  - source_matchers: [severity=critical]
    target_matchers: [severity=warning]
    equal: [namespace]
`;

describe('parseMatcher', () => {
  it.each([
    ['alertname = "Watchdog"', { name: 'alertname', op: '=', value: 'Watchdog' }],
    ['namespace=~"payments|shop"', { name: 'namespace', op: '=~', value: 'payments|shop' }],
    ['severity!=info', { name: 'severity', op: '!=', value: 'info' }],
    ['team!~"a.*"', { name: 'team', op: '!~', value: 'a.*' }],
  ])('%s', (s, m) => expect(parseMatcher(s)).toEqual(m));
  it('rejects nonsense', () => expect(parseMatcher('not a matcher')).toBeNull());
});

describe('parseRoutingConfig', () => {
  const cfg = parseRoutingConfig(CONFIG);
  it('builds the tree with inherited receivers, timing and flags', () => {
    expect(cfg.route).toMatchObject({ receiver: 'default', groupBy: ['namespace'], timing: { groupWait: '30s' }, path: [] });
    expect(cfg.route.routes.map((r) => [r.receiver, r.continue, r.path])).toEqual([['watchdog', false, [0]], ['pagerduty', true, [1]], ['slack', false, [2]]]);
    expect(cfg.route.routes[1].routes[0]).toMatchObject({ receiver: 'payments-pager', matchers: [{ name: 'namespace', op: '=~', value: 'payments|shop' }], path: [1, 0] });
    expect(cfg.route.routes[2].muteTimeIntervals).toEqual(['weekends']);
    expect(cfg.inhibitRules).toBe(1);
  });
  it('masks credentials: URLs to scheme and host, credential keys never shown', () => {
    const byName = Object.fromEntries(cfg.receivers.map((r) => [r.name, r]));
    expect(byName.watchdog.integrations).toEqual([{ type: 'webhook', target: 'https://watchdog.example.com/…' }]);
    expect(byName.slack.integrations).toEqual([{ type: 'slack', target: 'https://hooks.slack.com/… · channel #alerts', sendResolved: true }]);
    expect(byName.pagerduty.integrations).toEqual([{ type: 'pagerduty', target: 'pagerduty' }]);
    expect(JSON.stringify(cfg)).not.toMatch(/abc123|XXXX|hunter2|"abc"/);
  });
  it('refuses a config without a route', () => {
    expect(() => parseRoutingConfig('receivers: []')).toThrow(/no route/);
  });
});

describe('routeAlert', () => {
  const { route } = parseRoutingConfig(CONFIG);
  const go = (labels: string) => routeAlert(route, parseLabels(labels)).map((r) => r.receiver);
  it('first match wins without continue', () => expect(go('alertname=Watchdog, severity=critical')).toEqual(['watchdog']));
  it('continue lets later siblings match too, and children refine', () => {
    expect(go('alertname=X, severity=critical, namespace=payments')).toEqual(['payments-pager', 'slack']);
    expect(go('alertname=X, severity=critical, namespace=other')).toEqual(['pagerduty', 'slack']);
  });
  it('regexes are anchored', () => expect(go('severity=warningish')).toEqual(['default']));
  it('nothing matching falls to the root receiver', () => expect(go('severity=info')).toEqual(['default']));
});

describe('helpers', () => {
  it('maskUrl', () => {
    expect(maskUrl('https://a.example.com:8443/x?y=z')).toBe('https://a.example.com:8443/…');
    expect(maskUrl('<secret>')).toBe('<secret>');
    expect(maskUrl('not a url')).toBe('<hidden>');
  });
  it('parseLabels takes commas or lines and quotes', () => {
    expect(parseLabels('a=1, b="two"\nc = 3\nbad line')).toEqual({ a: '1', b: 'two', c: '3' });
  });
});
