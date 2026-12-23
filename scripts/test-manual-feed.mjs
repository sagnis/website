#!/usr/bin/env node
import assert from 'node:assert/strict';
import { artifactFromTag, mergeManualFeed, shouldUpdateDefaultRelease, compareBuildEntries } from './manual-feed.mjs';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const entry = (channel, version, build_id) => ({
	channel, version, build_id, artifact_version: channel === 'stable' ? version : `${version}-build.${build_id}`,
	tag: `v${channel === 'stable' ? version : `${version}-build.${build_id}`}`,
});

assert.throws(() => artifactFromTag('1.0.0', 'v1.0.0-alpha.1'));
assert.throws(() => artifactFromTag('1.0.0', 'v1.0.0.12345'));
assert.throws(() => artifactFromTag('1.0.0', 'v1.1.0-build.20261223120000'));
checks += 3;
ok(artifactFromTag('1.0.0', 'v1.0.0-build.20261223120000').build_id === '20261223120000', 'valid build tag parsed');

let feed = mergeManualFeed(null, entry('alpha', '1.0.0', '20261223120000'));
feed = mergeManualFeed(feed, entry('alpha', '1.0.0', '20261223130000'));
ok(feed.latest.build_id === '20261223130000' && feed.builds.length === 2, 'newer same-base build becomes latest');
feed = mergeManualFeed(feed, entry('alpha', '1.0.0', '20261223110000'));
ok(feed.latest.build_id === '20261223130000', 'late-published older build does not regress latest');
feed = mergeManualFeed(feed, entry('alpha', '1.0.0', '20261223130000'));
ok(feed.builds.length === 3 && feed.builds.filter((b) => b.tag === 'v1.0.0-build.20261223130000').length === 1, 'same tag deduplicated in history');
assert.throws(() => mergeManualFeed(feed, entry('beta', '1.1.0', '20261223140000')));
checks += 1;

ok(compareBuildEntries(entry('alpha', '1.0.10', '20261223000000'), entry('alpha', '1.0.2', '20261223999999')) > 0, 'base SemVer outranks build timestamp');
ok(shouldUpdateDefaultRelease({ released: true, channel: 'stable', version: '1.0.0' }, entry('alpha', '1.2.0', '20261223150000')) === false, 'Alpha never replaces Stable hero');
ok(shouldUpdateDefaultRelease({ released: true, channel: 'alpha', version: '1.0.0' }, entry('beta', '1.0.0', '20261223150000')) === true, 'Beta graduation can update non-stable default');
ok(shouldUpdateDefaultRelease({ released: true, channel: 'beta', version: '1.0.0' }, entry('alpha', '1.1.0', '20261223160000')) === false, 'Alpha never replaces Beta default');
ok(shouldUpdateDefaultRelease({ released: true, channel: 'alpha', version: '2.0.0' }, entry('beta', '1.0.0', '20261223010000')) === true, 'Beta over Alpha even when Alpha has higher base version and newer timestamp');
ok(shouldUpdateDefaultRelease({ released: true, channel: 'beta', version: '1.0.0', build_id: '20261223150000' }, entry('beta', '1.0.0', '20261223100000')) === false, 'older Beta build does not replace latest Beta');
ok(shouldUpdateDefaultRelease({ released: true, channel: 'beta', version: '1.0.0' }, entry('beta', '1.0.0', '20261223120000')) === true, 'newer Beta build replaces earlier Beta build');
ok(shouldUpdateDefaultRelease({ released: true, channel: 'stable', version: '0.9.0' }, entry('beta', '9.0.0', '20990101000000')) === false, 'even higher/newer Beta never replaces an existing Stable default');
ok(shouldUpdateDefaultRelease({ released: true, channel: 'alpha', version: '1.0.0' }, entry('stable', '1.0.0', '')) === true, 'Stable updates Stable default');

console.log(`Manual feed unit tests passed (${checks} assertions).`);
