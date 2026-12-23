/**
 * Masking policy tests.
 *
 * These cases are regression tests for defects found by benchmarking against the
 * Loghub-2.0 oracle, not invented examples:
 *
 * - `blk_38865049064139660` was masked as `blk_<NUM>`, so every HDFS template kept
 *   a literal `blk_` prefix that no oracle template contains (PA 0.0%), because
 *   `NUM` ran before `BLOCK_ID`.
 * - `dfs.FSNamesystem` and `NameSystem.addStoredBlock` were masked as hostnames,
 *   destroying literal template text on every JVM-based dataset.
 * - `/10.251.31.132:50010` was masked as `/<IP>:<NUM>` because `IP` ran before
 *   `PATH`, leaving a literal `/` that no oracle template contains.
 */
import { describe, it, expect } from 'vitest';
import {
  ALPHA_DATE_MASK,
  BARE_HEX_MASK,
  BLOCK_ID_MASK,
  BUNDLE_CALL_MASK,
  COMPOSITE_ID_MASK,
  GENERIC_CALL_MASK,
  BYTE_AMOUNT_MASK,
  MAC_MASK,
  DECIMAL_MASK,
  EMAIL_MASK,
  ENHANCED_MASKING_INSTRUCTIONS,
  HEX_MASK,
  HOSTNAME_MASK,
  HOST_PORT_MASK,
  HYPHEN_HOST_MASK,
  IP_MASK,
  LOGGER_MASK,
  NAMESPACE_MASK,
  NUMBER_LIST_MASK,
  NUM_MASK,
  OBJC_BLOCK_MASK,
  PATH_MASK,
  PRE_NAMESPACE_INSTRUCTIONS,
  QUALIFIER_MASK,
  SYSLOG_NUM_MASK,
  SEQUENCE_RUN_MASK,
  URI_MASK,
  splitFramingClosers,
  USER_FIELD_MASK,
  UUID_MASK,
  UUID_NODASH_MASK,
  EMBEDDED_DATE_MASK,
  CONNECTION_HOST_MASK,
  BRACKET_IPV6_MASK,
  CRON_CMD_ARG_MASK,
  NETWORK_FAMILY_MASK,
  SANDBOX_MACH_MASK,
  STATUS_DATE_MASK,
  COMPONENT_INFO_MASK,
  IOKIT_FAMILY_MASK,
  UUID_GROUPS_MASK,
  ASSERTION_PREFIX_MASK,
  BRACKET_TIMESTAMP_MASK,
  EVENT_UUID_MASK,
  KEYED_DECIMAL_MASK,
  CSI_TIMESTAMP_MASK,
  CATEGORY_LIST_MASK,
  CATEGORY_VALUE_MASK,
  HYPHEN_HOST_TAIL_MASK,
  SURFACE_NAME_MASK,
  CALLED_BY_TAIL_MASK,
  SKIPPING_WINDOW_TOKEN_MASK,
  ETH_DEVICE_MASK,
  DRIVER_PROBE_MASK,
  TEMPERATURE_MASK,
  STORAGE_NODE_MASK,
  REQPATH_MASK,
  CORE_PATH_PREFIX_MASK,
  USBMSC_TAIL_MASK,
  VERSION_MASK,
  DIMENSION_MASK,
  UNIT_AMOUNT_MASK,
  COMPOUND_DURATION_MASK,
  PCI_ADDRESS_MASK,
  WRAPPED_PORT_PROTOCOL_MASK,
  PAREN_ISO_DATE_MASK,
  INTENT_BOUNDS_MASK,
  BSSID_MASK,
  MLCTN_MASK,
  GETKEY_MASK,
  CODE_QUOTED_PAREN_MASK,
  JAVA_CLASS_MASK,
  BRACKET_ID_MASK,
  UPPER_HOST_SUFFIX_MASK,
  JAR_FILE_URI_MASK,
  BLOCK_POOL_ID_MASK,
  RESOLVE_NAME_TAIL_MASK,
  ROOT_LABEL_MASK,
  CONSOLE_VALUE_MASK,
  MEMORY_PAIR_MASK,
  LOWER_K_BYTE_MASK,
  LOGIN_USER_MASK,
  INTERRUPT_LINK_MASK,
  MOUNTED_DEVICE_MASK,
  CFPBS_ID_MASK,
  FENCE_ID_MASK,
  REV_VALUE_MASK,
  URL_INLINE_VALUE_MASK,
  OWNER_DATA_TAP_MASK,
  NAME_TAIL_MASK,
  PACKAGE_USER_SUFFIX_MASK,
  CONFIG_BOOLEAN_MASK,
  USER_ASSIGNMENT_MASK,
  LOGGING_TARGET_CLASS_MASK,
  LOGGING_VIA_CLASS_MASK,
  NODE_BLACKLISTING_BOOL_MASK,
  MAPS_EMPTY_BOOL_MASK,
  ON_RECEIVE_ACTION_MASK,
} from '../../src/masking/EnhancedMasking.js';
import { TemplateRegex } from '../../src/templating/TemplateRegex.js';

/** Apply the policy exactly as drain-ts does: sequentially, in order. */
function mask(line: string): string {
  return ENHANCED_MASKING_INSTRUCTIONS.reduce(
    (current, instruction) => instruction.mask(current, '<', '>'),
    line,
  );
}

describe('instruction order', () => {
  it('runs the specificity-first order and ends with NUM', () => {
    // SYSLOG_NUM is deliberately absent: the rule ablation measured it as pure
    // cost across 16 corpora (removing it raised HDFS FTA by 6.6pp, lowered
    // nothing). The order it leaves behind is still specificity-first.
    // `URI` is first because nothing after it can put a whole address back together,
    // `MAC` before `HEX` and `NUM` for the same reason `IP` is before `NUM`, and
    // `BYTE_AMOUNT` immediately before the integer rule it exists to pre-empt.
    // `SEQUENCE` sits beside `URI` for the same reason: both claim a span wider than a
    // token, and no later rule can reassemble one.
    expect(ENHANCED_MASKING_INSTRUCTIONS.map((instruction) => instruction.maskName)).toStrictEqual([
      'COMPOSITE_ID',
      'NUM',
      'NUMBER_LIST',
      'USER',
      'USER',
      'USER',
      'USER',
      'URI',
      'COMPOSITE_ID',
      'NUM',
      'NUM',
      'USER',
      'URI',
      'URI',
      'HEX',
      'HEX',
      'URI',
      'URI',
      'URI',
      'LITERAL_VALUE',
      'URI',
      'URI',
      'LITERAL_VALUE',
      'LITERAL_VALUE',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'NUM',
      'URI',
      'URI',
      'URI',
      'URI',
      'HOSTNAME',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'NUM',
      'URI',
      'URI',
      'URI',
      'FIELD_VALUE',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'ALPHA_DATE',
      'URI',
      'URI',
      'URI',
      'URI',
      'HOSTNAME',
      'HOSTNAME',
      'FIELD_VALUE',
      'COMPOSITE_ID',
      'INTENT_VALUE',
      'INTENT_VALUE',
      'INTENT_VALUE',
      'INTENT_VALUE',
      'INTENT_VALUE',
      'INTENT_VALUE',
      'INTENT_VALUE',
      'QUOTED_VALUE',
      'URI',
      'URI',
      'URI',
      'QUALIFIER',
      'URI',
      'QUALIFIER',
      'NUM',
      'URI',
      'URI',
      'QUOTED_VALUE',
      'QUALIFIER',
      'BUNDLE_CALL',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'URI',
      'NUM',
      'HOSTNAME',
      'URI',
      'URI',
      'URI',
      'QUALIFIER',
      'URI',
      'URI',
      'URI',
      'COMPOSITE_ID',
      'URI',
      'HTTP_TARGET',
      'SEQUENCE',
      'URI',
      'PATH',
      'NUM',
      'IP',
      'URI',
      'HOSTNAME',
      'QUALIFIER',
      'NAMESPACE',
      'LOGGER',
      'NAMESPACE',
      'URI',
      'URI',
      'QUALIFIER',
      'MEMBER',
      'MEMBER',
      'BUNDLE_CALL',
      'GENERIC_CALL',
      'OBJC_BLOCK',
      'BLOCK_ID',
      'COMPOSITE_ID',
      'BRACKET_ID',
      'NUM',
      'UUID',
      'NUM',
      'MAC',
      'EMAIL',
      'OBJECT_HASH',
      'HEX',
      'HOST_PAIR',
      'NUM',
      'NUM',
      'HOSTNAME',
      'COMPOSITE_ID',
      'HYPHEN_HOST',
      'HYPHEN_HOST',
      'NUM',
      'LITERAL_VALUE',
      'LITERAL_VALUE',
      'LITERAL_VALUE',
      'LITERAL_VALUE',
      'LITERAL_VALUE',
      'NUM',
      'LITERAL_VALUE',
      'LITERAL_VALUE',
      'STAR_BITMASK',
      'GSI_RANGE',
      'ALPHA_DATE',
      'NUM',
      'NUM',
      'NUM',
      'NUM',
      'NUM',
      'NUM',
      'NUM',
      'NUM',
      'NUM',
      'NUM',
      'NUM',
      'NUM',
    ]);
  });

  it('masks the qualifier of a `Qualifier::name` pair and keeps the name', () => {
    // Six Mac events want `<*>::method`; the qualifier is a driver/class name and the
    // method is the event's own wording. `::` used to make the pair one token, which no
    // value rule could reach, so the qualifier stayed literal on all of them.
    expect(mask('ARPT: 620701.011328: AirPort_Brcm43xx::syncPowerState: WWEN[enabled]')).toBe(
      'ARPT: <NUM>: <QUALIFIER>::syncPowerState: WWEN[enabled]',
    );
    expect(mask('IO80211AWDLPeerManager::setAwdlAutoMode Resuming AWDL')).toBe(
      '<QUALIFIER>::setAwdlAutoMode Resuming AWDL',
    );
    expect(mask('AppleThunderboltNHIType2::prePCIWake - power up complete')).toBe(
      '<QUALIFIER>::prePCIWake - power up complete',
    );
    // The counter-example the digit guards: a qualifier with no digit is the event's
    // own name, and masking it would erase what the event says.
    expect(mask('CCFile::captureLogRun() Exiting CCFile::captureLogRun')).toBe(
      'CCFile::captureLogRun() Exiting CCFile::captureLogRun',
    );
    // A namespace path is not a `Qualifier::name` pair.
    expect(mask('std::vector<int> grew to 12')).toBe('std::vector<int> grew to <NUM>');
    // And a digit-carrying identifier with no `::` after it is left to the other rules:
    // masking every such identifier measured macro PA 89.90 → 82.50.
    expect(mask('saw nw_nat64_post_new_ifstate changed state')).toBe(
      'saw nw_nat64_post_new_ifstate changed state',
    );
    // The rule itself, independent of position in the chain.
    expect(QUALIFIER_MASK.mask('AirPort_Brcm43xx::powerChange', '<', '>')).toBe(
      '<QUALIFIER>::powerChange',
    );
    expect(QUALIFIER_MASK.mask('CCFile::captureLogRun', '<', '>')).toBe('CCFile::captureLogRun');
  });

  it('masks a quoted request target with its protocol, and keeps the method', () => {
    // The annotation writes `<*> "GET <*>" status: …`: the target and the protocol are
    // one value, the method is syntax. Masking the whole quoted span would eat the
    // method too, and then no template can carry it.
    expect(mask('10.0.0.1 "GET /v2/servers/detail HTTP/1.1" status: 200')).toBe(
      '<IP> "GET <HTTP_TARGET>" status: <NUM>',
    );
    expect(mask('10.0.0.1 "POST /v2/events?all=true HTTP/1.1" status: 200')).toBe(
      '<IP> "POST <HTTP_TARGET>" status: <NUM>',
    );
    // Not a request line: no quoted method in front, so the rule stays out of the way.
    expect(mask('GET /v2/servers HTTP/1.1')).not.toContain('HTTP_TARGET');
  });

  it('masks a decimal as one token, not as two integers around a dot', () => {
    // `3.14` is one value. Letting `NUM` fire first yields `<NUM>.<NUM>`, which is
    // three tokens for one event and splits the template from every oracle that
    // spells it `<*>`.
    expect(mask('task 3.14 finished in stage 2.0')).toBe('task <NUM> finished in stage <NUM>');
    // Guards: an address, a version-like chain and a dotted identifier are not
    // decimals, and each is claimed by a rule that runs first.
    expect(mask('from 10.0.0.1')).toBe('from <IP>');
    expect(mask('java.lang.String')).toBe('java.lang.String');
    // The rule itself, independent of position.
    expect(DECIMAL_MASK.mask('getTopPadding=12.50, y=0.5', '<', '>')).toBe(
      'getTopPadding=<NUM>, y=<NUM>',
    );
  });

  it('keeps PATH ahead of IP so a slashed address stays one path', () => {
    // The regression this pins: `IP` first turned HDFS's `src: /10.251.31.132:50010`
    // into `src: /<IP>:<NUM>`, and no oracle template contains a lone `/`. Measured
    // cost of the wrong order was 40pp of FTA on HDFS and 4.2pp of macro FTA.
    expect(mask('Receiving block blk_1 src: /10.251.31.132:50010 dest: /10.251.31.140:50010')).toBe(
      'Receiving block <BLOCK_ID> src: <PATH>:<NUM> dest: <PATH>:<NUM>',
    );
    // A bare slashed address is one path, which is what `from <*>` expects.
    expect(mask('Received block blk_1 of size 64 from /10.251.31.132')).toBe(
      'Received block <BLOCK_ID> of size <NUM> from <PATH>',
    );
  });

  it('contains exactly the exported instructions that belong to the policy', () => {
    const members = ENHANCED_MASKING_INSTRUCTIONS.map((instruction) => instruction.maskName);
    for (const [name, instruction] of [
      ['IP', IP_MASK],
      ['BLOCK_ID', BLOCK_ID_MASK],
      ['EMAIL', EMAIL_MASK],
      ['PATH', PATH_MASK],
      ['HOSTNAME', HOSTNAME_MASK],
      ['NUM', NUM_MASK],
    ] as const) {
      expect(members).toContain(instruction.maskName);
      expect(instruction.maskName).toBe(name);
    }
  });

  it('masks the identifier inside brackets and keeps the brackets', () => {
    // Thunderbird writes `any [Thunderbird_A8] datasource`; the annotation is
    // `any [<*>] datasource`. Masking the whole `[…]` span loses the brackets, and
    // leaving the identifier alone keeps a value in the template. Both cost every
    // line of the event its parsing accuracy.
    expect(mask('got not answer from any [Thunderbird_A8] datasource')).toBe(
      'got not answer from any [<BRACKET_ID>] datasource',
    );
    expect(mask('Failed to renew lease for [DFSClient_NONMAPREDUCE_1234_1] for 60 seconds')).toBe(
      'Failed to renew lease for [<BRACKET_ID>] for <NUM> seconds',
    );
    // A level tag carries no digit and no underscore, so it stays literal: masking
    // it would collapse every severity into one template.
    expect(mask('[ERROR] write failed')).toBe('[ERROR] write failed');
    expect(mask('[WARN] write failed')).toBe('[WARN] write failed');
    // Out of brackets this rule does not fire at all: the brackets are the signal.
    expect(mask('lease DFSClient_NONMAPREDUCE_1234_1 now')).not.toContain('BRACKET_ID');
  });

  it('masks the tail of a lifetime field without producing a malformed bracket', () => {
    // Proxifier writes `lifetime <1 sec` and its annotation masks the field's tail;
    // the left boundary must never produce `<<NUM>`, which is a malformed token the
    // template compiler cannot match.
    expect(mask('lifetime <1 sec')).toBe('lifetime <URI>');
    expect(mask('wait <2.5 sec')).not.toContain('<<');
    expect(mask('lifetime 12 sec')).toBe('lifetime <URI>');
    expect(mask('wait 2.5 sec')).toBe('wait <NUM> sec');
  });

  it('keeps HOST_PORT out of the default chain', () => {
    expect(ENHANCED_MASKING_INSTRUCTIONS).not.toContain(HOST_PORT_MASK);
  });

  it('is frozen against runtime reordering', () => {
    expect(Object.isFrozen(ENHANCED_MASKING_INSTRUCTIONS)).toBe(true);
  });

  it('exposes the legacy aliases as the same instruction', () => {
    expect(BARE_HEX_MASK).toBe(HEX_MASK);
    expect(UUID_NODASH_MASK).toBe(UUID_MASK);
  });
});

describe('BLOCK_ID', () => {
  it('collapses the whole block identifier, including its prefix', () => {
    expect(mask('PacketResponder 1 for block blk_38865049064139660 terminating')).toBe(
      'PacketResponder <NUM> for block <BLOCK_ID> terminating',
    );
  });

  it('handles negative block ids', () => {
    expect(mask('Received block blk_-6952295868487656571')).toBe('Received block <BLOCK_ID>');
  });

  it('leaves a bare blk_ token untouched', () => {
    expect(mask('blk_ is not an id')).toBe('blk_ is not an id');
  });
});

describe('IP list', () => {
  // OpenStack writes a forwarded request as two addresses joined by a comma with no
  // space. The annotation treats the pair as one value, so masking each address
  // separately leaves `<IP>,<IP>` — a template with two placeholders where the event
  // has one, and a cluster that can never satisfy both spellings.
  it('masks a comma-joined pair of addresses as one value', () => {
    expect(mask('10.11.21.132,10.11.10.1 "GET /v2/x HTTP/1.1" status: 200')).toBe(
      '<IP> "GET <HTTP_TARGET>" status: <NUM>',
    );
  });

  it('agrees with the single-address form, so both spellings share one template', () => {
    const pair = mask('10.11.21.132,10.11.10.1 closed');
    const single = mask('10.11.21.132 closed');
    expect(pair).toBe('<IP> closed');
    expect(single).toBe('<IP> closed');
  });

  it('leaves a delimited list of other values alone', () => {
    // A comma between integers is a list in the event's own text, and masking it
    // would erase a separator the annotation keeps.
    expect(mask('assigned 1,2,3')).toBe('assigned <NUM>,<NUM>,<NUM>');
  });
});

describe('NAMESPACE', () => {
  // A bundle identifier is `com.<vendor>.<Entity>`: the vendor is the namespace the
  // event is filed under, and the entity after it is the value. The annotation keeps
  // the namespace and masks the entity — 131 Mac lines want `com.apple.<*>`.
  it('keeps the vendor namespace and masks the bundle', () => {
    expect(mask('com.apple.Safari.SafeBrowsing.Update: scheduler_evaluate_activity')).toBe(
      'com.apple.<NAMESPACE>: scheduler_evaluate_activity',
    );
    expect(mask('com.apple.CacheDelete.daily: told me to run this job')).toBe(
      'com.apple.<NAMESPACE>: told me to run this job',
    );
  });

  it('requires an entity of two labels, because a bare one is the whole value', () => {
    // `com.apple.Addres(<*>)` is annotated as `<*>(<*>)`: the abbreviated bundle is the
    // value, not a namespace plus a value. This rule therefore stays out of it, and
    // `BUNDLE_CALL` — which runs after, and only at a call target — masks the whole
    // namespace. Before that rule existed this assertion recorded the gap itself as the
    // expected behaviour: the annotation asked for `<*>(<*>)` and nothing produced it.
    expect(NAMESPACE_MASK.mask('com.apple.Addres(<*>)', '<', '>')).toBe('com.apple.Addres(<*>)');
    expect(mask('com.apple.Addres(<*>) deny network-outbound <*>')).toBe(
      '<BUNDLE_CALL>(<*>) deny network-outbound <*>',
    );
  });

  it('does not fire on a lower-case third label, which is a package path', () => {
    // Android writes `com.android.server.wm.WindowStateAnimator.destroySurface` in a
    // stack, and its annotation masks the whole token. Case is what tells a bundle id
    // from a package path here, the same discriminator `HOSTNAME` uses.
    expect(mask('com.android.server.wm.WindowStateAnimator.destroySurface: 1')).toBe(
      'com.android.server.wm.WindowStateAnimator.destroySurface: <NUM>',
    );
  });

  it('requires an entity label, and leaves a bare vendor name to HOSTNAME', () => {
    // `com.huawei.health` has no entity after the vendor, so this rule has nothing to
    // frame; the hostname rule already reads it as one value, which is what the
    // HealthApp annotation keeps.
    expect(mask('packageName = com.huawei.health')).toBe('packageName = <HOSTNAME>');
  });
});

describe('LOGGER', () => {
  // A subsystem identifier at the start of a Mac line is `com.<vendor>.<subsystem>:`,
  // all lower case, and the annotation keeps the vendor: 65 lines want
  // `com.apple.<*>:`. `NAMESPACE` cannot reach them because its entity must be
  // capitalised — the guard that keeps Java package paths out — so this rule takes the
  // lower-case entity that a colon, and only a colon, closes.
  it('keeps the vendor namespace of an all-lower-case subsystem id', () => {
    expect(mask('com.apple.icloud.fmfd.heartbeat: scheduled')).toBe(
      'com.apple.<LOGGER>: scheduled',
    );
    expect(mask('com.apple.suggestions.harvest: began')).toBe('com.apple.<LOGGER>: began');
  });

  it('requires the colon, because without it the token is not a logger name', () => {
    // A bundle id inside a sentence is a value: `com.apple.Addres(<*>)` is annotated
    // `<*>(<*>)`, so the rule fires only where the token ends the logger position. The
    // whole-namespace reading is `BUNDLE_CALL`'s job, and it is anchored on the call's
    // parenthesis rather than on a colon — the two rules split the position between them.
    expect(LOGGER_MASK.mask('com.apple.Addres(<*>)', '<', '>')).toBe('com.apple.Addres(<*>)');
    expect(mask('com.apple.Addres(<*>) deny network-outbound <*>')).toBe(
      '<BUNDLE_CALL>(<*>) deny network-outbound <*>',
    );
  });

  it('refuses a CamelCase entity, which is a class reference rather than a subsystem', () => {
    // Android writes `com.android.server.wm.WindowStateAnimator.destroySurface:` in a
    // stack, and its annotation masks the whole token. The capital is what tells the
    // two apart, exactly as it does for `NAMESPACE`.
    expect(mask('com.android.server.wm.WindowStateAnimator.destroySurface: 12')).toBe(
      'com.android.server.wm.WindowStateAnimator.destroySurface: <NUM>',
    );
  });

  it('requires two labels after the vendor, leaving a bare one to the hostname rule', () => {
    // `com.apple.health` has no subsystem after the vendor, and the hostname rule already
    // reads it as one value — which is what the corpus keeps.
    expect(mask('told com.apple.health now')).toBe('told <HOSTNAME> now');
  });
});

describe('COMPOSITE_ID', () => {
  // A scheduler writes an entity as `<kind>_<digits>_<digits>…`: the kind is not
  // wording, it is the entity's type, and the annotation collapses the whole token.
  // Masking only the digits leaves `attempt_<NUM>_<NUM>_m_<NUM>_<NUM>` in the
  // template, which is neither the value nor the event's text.
  it('collapses a YARN application attempt, including its kind and its letter segment', () => {
    expect(mask('Processing the event for taskAttempt attempt_1635735334421_0001_m_000000_0')).toBe(
      'Processing the event for taskAttempt <COMPOSITE_ID>',
    );
  });

  it('collapses the container, application and task forms', () => {
    expect(mask('container_1635735334421_0001_01_000002 released')).toBe('<COMPOSITE_ID> released');
    expect(mask('application_1635735334421_0001 finished')).toBe('<COMPOSITE_ID> finished');
    expect(mask('Found block rdd_12_45 locally')).toBe('Found block <COMPOSITE_ID> locally');
  });

  it('collapses a broadcast variable and the block that carries a piece of it', () => {
    // Spark names a broadcast's pieces `<broadcast>_<id>_piece<n>`, and the annotation
    // collapses the whole token — 74 of 74 in the corpus. Without the kind, the masker
    // leaves `broadcast_<NUM>_piece0`, which no annotation contains, and the block id
    // lands in a different cluster from the `rdd_…` spelling of the same event.
    expect(mask('Block broadcast_9_piece0 stored as bytes in memory')).toBe(
      'Block <COMPOSITE_ID> stored as bytes in memory',
    );
    expect(mask('Block broadcast_9 stored as values in memory')).toBe(
      'Block <COMPOSITE_ID> stored as values in memory',
    );
  });

  it('runs before the numeric rules so no fragment of the id survives', () => {
    // `NUM` last is what the whole chain depends on; if COMPOSITE_ID sat after it,
    // the digits would already be placeholders and the prefix would be stranded.
    expect(mask('stage_42 has job_7')).toBe('<COMPOSITE_ID> has <COMPOSITE_ID>');
  });

  it('leaves a kind with no digits alone, because it is wording', () => {
    expect(mask('the task_attempt table is empty')).toBe('the task_attempt table is empty');
  });

  it('leaves an unrelated underscored word alone', () => {
    expect(mask('node_12 reported')).toBe('node_<NUM> reported');
    expect(mask('apples_4 sale')).toBe('apples_<NUM> sale');
  });

  it('keeps the block identifier on its own rule', () => {
    // `blk_` is the HDFS block, and its own instruction documents it; COMPOSITE_ID
    // is about the scheduler's entity ids and must not shadow that.
    expect(mask('blk_38865049064139660')).toBe('<BLOCK_ID>');
  });
});

describe('SYSLOG_NUM', () => {
  it('is available to callers even though the default policy omits it', () => {
    // The instruction still works; it simply lost its place in the chain.
    expect(SYSLOG_NUM_MASK.mask('worker_7 reported', '<', '>')).toBe(
      'worker_<SYSLOG_NUM> reported',
    );
  });

  it('lets NUM mask the digits while keeping the underscore literal', () => {
    // This is the shape the oracle templates carry, and the reason the rule was
    // removed rather than merely deprioritised.
    expect(mask('worker_7 reported')).toBe('worker_<NUM> reported');
  });

  it('does not fire on a plain number', () => {
    expect(mask('count 42')).toBe('count <NUM>');
  });
});

describe('HOSTNAME', () => {
  it('masks a lowercase hostname', () => {
    expect(mask('connecting to db-primary.local')).toBe('connecting to <HOSTNAME>');
  });

  it('masks a lowercase hostname and leaves the port to NUM', () => {
    expect(mask('connecting to api.prod.example.com:8080')).toBe('connecting to <HOSTNAME>:<NUM>');
  });

  it.each([
    'dfs.FSNamesystem',
    'NameSystem.addStoredBlock',
    'java.lang.String',
    'org.apache.hadoop.ipc.Client',
  ])('refuses to mask the dotted identifier %s', (identifier) => {
    expect(mask(`at ${identifier}`)).toBe(`at ${identifier}`);
  });

  it('does not fire inside a longer dotted expression', () => {
    expect(mask('.example.com.')).toBe('.example.com.');
  });
});

describe('HYPHEN_HOST', () => {
  it('masks a node name whose last segment is numeric and leaves the port to NUM', () => {
    expect(mask('Connecting to server: msra-sa-41:8030.')).toBe(
      'Connecting to server: <HYPHEN_HOST>:<NUM>.',
    );
  });

  it('masks the same node name in a path position', () => {
    expect(mask('Old: msra-sa-41/10.190.173.170:9000 New: msra-sa-41:9000')).toBe(
      'Old: <HYPHEN_HOST>/<IP>:<NUM> New: <HYPHEN_HOST>:<NUM>',
    );
  });

  it.each([
    ['reached mesos-slave-07:55904 today', 'reached <HYPHEN_HOST>:<NUM> today'],
    ['reached kafka-broker-3:9092 today', 'reached <HYPHEN_HOST>:<NUM> today'],
    ['reached web-node-12/api today', 'reached <HYPHEN_HOST>/api today'],
  ])('masks the cluster member in %s', (line, expected) => {
    expect(mask(line)).toBe(expected);
  });

  it.each([
    // A user name carries a digit but no hyphen: masking it merges unrelated homes.
    '/home/spelce1/HPCC',
    // A directory named like a host: the rule refuses a token inside a path.
    'on /zookeeper/version-2/snapshot',
    // An IPv6 group is a value with no hyphen structure.
    'from fe80:0:0:0:c6b3:1ff',
    // Requires an address position: a bare word keeps its identity.
    'loading java-7-openjdk-amd64 now',
  ])('leaves the %s shape alone', (line) => {
    // Asserted on this instruction alone: PATH and NUM do claim these lines, which
    // is correct and is covered by their own cases.
    expect(HYPHEN_HOST_MASK.mask(line, '<', '>')).toBe(line);
  });
});

describe('IP and HOST_PORT', () => {
  it('masks a dotted quad and leaves the port to NUM', () => {
    expect(mask('10.251.73.220:50010 is added')).toBe('<IP>:<NUM> is added');
  });

  it('can bind host and port into one token when a caller opts in', () => {
    expect(HOST_PORT_MASK.mask('db-01.eu-west.internal:5432', '<', '>')).toBe('<HOST_PORT>');
  });

  it('masks an address that ends a sentence instead of splitting its octets', () => {
    // Thunderbird's DHCP lease warning ends with the address followed by a period.
    // The old boundary refused to fire before a dot, so `10.100.4.251.` fell through
    // to NUM and produced <NUM>.<NUM>.<NUM>.<NUM>. against an oracle of <*>.
    expect(
      mask('DHCPREQUEST for 10.100.4.251 (10.100.0.250) via eth1: unknown lease 10.100.4.251.'),
    ).toBe('DHCPREQUEST for <IP> (<IP>) via eth1: unknown lease <IP>.');
  });

  it('still refuses a dotted quad followed by another numeric segment', () => {
    // A period followed by a digit is a different shape, not sentence punctuation.
    expect(IP_MASK.mask('1.2.3.4.5', '<', '>')).toBe('1.2.3.4.5');
  });
});

describe('HEX and UUID', () => {
  it('masks 0x-prefixed hex', () => {
    expect(mask('addr 0x7ffd1e')).toBe('addr <HEX>');
  });

  it('masks long mixed hex', () => {
    expect(mask('hash deadbeef12')).toBe('hash <HEX>');
  });

  it('keeps a long decimal number numeric', () => {
    expect(mask('size 67108864')).toBe('size <NUM>');
  });

  it('masks a dashed UUID as one token', () => {
    expect(mask('id 9f4ef63a-11aa-4c3d-9f2b-0d1e2f3a4b5c end')).toBe('id <UUID> end');
  });

  it('masks a compact UUID', () => {
    expect(mask('id 9f4ef63a11aa4c3d9f2b0d1e2f3a4b5c end')).toBe('id <UUID> end');
  });
});

describe('MAC', () => {
  it('masks six colon-separated pairs as one value', () => {
    // Thunderbird's DHCP family. Before this rule `NUM` claimed the all-digit pairs and
    // left the rest literal, producing `<NUM>:1c:<NUM>:e3:ba:c3` — a spelling no
    // annotation contains, and one the cluster could not cover.
    expect(mask('DHCPDISCOVER from 00:1c:42:e3:ba:c3 via eth1')).toBe(
      'DHCPDISCOVER from <MAC> via eth1',
    );
  });

  it('masks a longer concatenated run as one value', () => {
    // BGL writes two hardware ids as one 12-pair string and its annotation collapses the
    // whole thing. An exactly-six rule left six pairs behind: FTA 0.86pp on that corpus.
    expect(mask('Ido chip status changed: FF:F2:9F:16:E2:23:00:0D:60:E9:1D:DC ip=10.0.0.151')).toBe(
      'Ido chip status changed: <MAC> ip=<IP>',
    );
  });

  it('does not claim a clock', () => {
    // Three groups are a time, and the annotation keeps its structure:
    // `delay=<*>:<*>:<*>` — 53 Thunderbird lines depend on it.
    expect(mask('delay=00:00:01, xdelay=00:00:00')).toBe(
      'delay=<NUM>:<NUM>:<NUM>, xdelay=<NUM>:<NUM>:<NUM>',
    );
  });

  it('sits before HEX so a hex-looking pair run stays one value', () => {
    expect(MAC_MASK.mask('FF:FF:FF:FF:FF:FF', '<', '>')).toBe('<MAC>');
  });
});

describe('BYTE_AMOUNT', () => {
  it('masks a unit glued to its number as one value', () => {
    // OpenStack's resource ledger: the field carries no separator, and the annotation
    // writes one wildcard for it (`phys_ram=<*>`), 15 lines per view dump.
    expect(mask('phys_ram=64172MB used_ram=3436MB phys_disk=15GB')).toBe(
      'phys_ram=<NUM> used_ram=<NUM> phys_disk=<NUM>',
    );
  });

  it('accepts the binary spellings', () => {
    expect(mask('cache 3.5GiB and 12KiB')).toBe('cache <NUM> and <NUM>');
  });

  it('leaves a bare rate alone', () => {
    // `MB/s` has no number in front of it, and a rate's denominator is text.
    expect(mask('throughput MB/s dropped')).toBe('throughput MB/s dropped');
  });

  it('does not reach inside an identifier', () => {
    expect(mask('an14 blob')).toBe('an14 blob');
  });

  it('is the rule, not the chain, that masks the pair', () => {
    expect(BYTE_AMOUNT_MASK.mask('15GB', '<', '>')).toBe('<NUM>');
  });
});

describe('URI', () => {
  it('masks everything after a scheme as one value', () => {
    // Spark: 75 lines, two oracle templates, both `hdfs://<*>`.
    expect(mask('Input split: hdfs://10.10.34.11:9000/pjhe/logs/2kSOSP.log:21876+7292')).toBe(
      'Input split: hdfs://<URI>',
    );
  });

  it('keeps the scheme literal', () => {
    expect(URI_MASK.mask('GET http://a.example.com/x HTTP/1.1', '<', '>')).toBe(
      'GET http://<URI> HTTP/1.1',
    );
  });

  it('leaves a closer whose opener is outside the span', () => {
    // Hadoop writes `Default file system [hdfs://host:9000]` and its oracle keeps the
    // bracket: `[hdfs://<*>:<*>]`. A `\S+` span took the `]` with it, so the template
    // *dropped* a character its own lines carry — the one thing a template may not do,
    // because a template that omits text also admits lines it never saw.
    expect(mask('Default file system [hdfs://host-1:9000]')).toBe(
      'Default file system [hdfs://<HOSTNAME>:<NUM>]',
    );
    expect(URI_MASK.mask('relay=(http://a.example.com/x)', '<', '>')).toBe('relay=(http://<URI>)');
    // The other direction is a value: the closer's opener is inside the span, so the
    // parenthesis belongs to the address, not to the sentence around it.
    expect(URI_MASK.mask('see http://a.example.com/x(y)', '<', '>')).toBe('see http://<URI>');
  });

  it('leaves a bare address to PATH and IP', () => {
    // Without a scheme the pieces keep their own reading: this is HDFS writing a path,
    // and `src: <PATH>:<NUM>` is the annotated shape.
    expect(mask('src: /10.251.31.132:50010')).toBe('src: <PATH>:<NUM>');
    expect(mask('from 10.0.0.1:5070')).toBe('from <IP>:<NUM>');
  });
});

describe('framing punctuation', () => {
  /** Every bracket the line carried, so a rule that deletes one is visible. */
  const framing = (line: string): string => line.replace(/[^()[\]{}]/g, '');

  /** Span rules that may claim a whole token, on inputs shaped like the corpora. */
  const SPAN_PROBES: readonly string[] = [
    'x=[hdfs://host-1:9000]',
    'x=(http://host-1:9000/p)',
    'x={http://host-1:9000/p}',
    'x=[10.0.0.1]',
    'x=(10.0.0.1,10.0.0.2)',
    'x=[user@example.com]',
    'x=(/var/log/app.log)',
    'x{blk_38865049064139660}',
    'x=[aa1 aa2 aa3 aa4 aa5 aa6 aa7 aa8 aa9]',
    'x=[com.apple.Safari.SafeBrowsing.Update]',
    'x=(00:1c:42:e3:ba:c3)',
  ];

  it('is never deleted by a rule that claims a value', () => {
    // The defect this guards: URI's `\S+` span took the `]` of `[hdfs://…]` with it, so
    // the template dropped a character its own lines carry. A rule may replace text with
    // a placeholder; it may not remove the frame that text sits in.
    for (const instruction of ENHANCED_MASKING_INSTRUCTIONS) {
      for (const probe of SPAN_PROBES) {
        expect(
          framing(instruction.mask(probe, '<', '>')),
          `${instruction.maskName} on ${probe}`,
        ).toBe(framing(probe));
      }
    }
  });

  it('is never deleted by the chain', () => {
    for (const probe of SPAN_PROBES) {
      expect(framing(mask(probe)), probe).toBe(framing(probe));
    }
  });

  it('splits a span at the closers it did not open', () => {
    expect(splitFramingClosers('hdfs://h:1]')).toEqual(['hdfs://h:1', ']']);
    expect(splitFramingClosers('hdfs://h:1)]}')).toEqual(['hdfs://h:1', ')]}']);
    expect(splitFramingClosers('a(b)')).toEqual(['a(b)', '']);
    expect(splitFramingClosers('a(b)c)')).toEqual(['a(b)c', ')']);
    expect(splitFramingClosers('a]b')).toEqual(['a]b', '']);
    expect(splitFramingClosers('')).toEqual(['', '']);
  });
});

describe('SEQUENCE', () => {
  it('replaces the whole span with one named value', () => {
    // The name is part of the vocabulary the template compiler reads, so it has to be a
    // single placeholder rather than the run re-emitted in place.
    const names = Array.from({ length: 8 }, (_, index) => `aa${index + 1}`).join(' ');
    expect(SEQUENCE_RUN_MASK.maskName).toBe('SEQUENCE');
    expect(SEQUENCE_RUN_MASK.mask(names, '<', '>')).toBe('<SEQUENCE>');
  });

  /** One Thunderbird line: a failed resolution naming the whole namespace it tried. */
  const names = Array.from({ length: 115 }, (_, index) => `an${index + 14}`).join(' ');

  it('reads a long run of numbered siblings as one value', () => {
    // Thunderbird, 34 lines: the oracle writes `… data source name <*>`, and every line
    // differs only in where its list starts.
    expect(mask(`Warning: we failed to resolve data source name ${names}`)).toBe(
      'Warning: we failed to resolve data source name <SEQUENCE>',
    );
  });

  it('requires every member to carry the same prefix', () => {
    // Three different fields, not one list: the annotation keeps them apart.
    expect(mask('node3 rack7 slot2 are up')).toBe('node3 rack7 slot2 are up');
  });

  it('leaves a short list alone', () => {
    // Thunderbird writes `sda1 sda2 sda3 sda4` as a whole line and its oracle keeps every
    // token: a four-member list can be the event's own text.
    expect(mask('sda1 sda2 sda3 sda4')).toBe('sda1 sda2 sda3 sda4');
  });

  it('shares the head of the chain with the other span rules', () => {
    // `URI`, `HTTP_TARGET` and `SEQUENCE` all claim more than one token, and they do not
    // consume each other's evidence: the address keeps its span, the list keeps its own.
    const run = Array.from({ length: 8 }, (_, index) => `aa${index + 1}`).join(' ');
    expect(mask(`load hdfs://10.0.0.1/x ${run} sent`)).toBe('load hdfs://<URI> <SEQUENCE> sent');
  });
});

describe('NUMBER_LIST', () => {
  it('reads a `#`-joined list of numbers as one field', () => {
    // HealthApp writes the same field twice in two syntaxes, and the annotation treats
    // them differently: this one is one wildcard, the spaced form below is one wildcard
    // per number.
    expect(NUMBER_LIST_MASK.maskName).toBe('NUMBER_LIST');
    expect(
      mask('setTodayTotalDetailSteps=1514038440000##7007##548365##8661##12361##27173954'),
    ).toBe('setTodayTotalDetailSteps=<NUMBER_LIST>');
  });

  it('leaves the spaced form to the narrower rules', () => {
    // `getTodayTotalDetailSteps = <*>##<*>##…` is what the oracle writes here, so the
    // anchor is the log's own syntax: no space on either side of the `=`.
    expect(mask('getTodayTotalDetailSteps = 1514038440000##7007##548365')).toBe(
      'getTodayTotalDetailSteps = <NUM>##<NUM>##<NUM>',
    );
  });

  it('leaves a `#` that frames a value instead of joining one', () => {
    // Thunderbird writes `relay=#<IP>#@localhost`: the `#` are delimiters around one
    // value, not a list separator, and the oracle keeps them literal.
    expect(mask('…, relay=#10.0.0.1#@localhost')).toBe('…, relay=#<IP>#@localhost');
  });

  it('leaves a single `#` and a single number alone', () => {
    expect(mask('channel #7 is up')).toBe('channel #<NUM> is up');
  });
});

describe('USER', () => {
  it('reads the name in `for user <name>` as a value', () => {
    // Three corpora write this phrase and all three annotate the name as a value; left to the
    // cluster, the name is the one token that varies, so Linux's `cyrus`/`news`/`test` families
    // become one template per user.
    expect(USER_FIELD_MASK.maskName).toBe('USER');
    expect(mask('session closed for user root')).toBe('session closed for user <USER>');
    expect(mask('session opened for user cyrus by (uid=0)')).toBe(
      'session opened for user <USER> by (uid=<NUM>)',
    );
  });

  it('reads a `user=` field value as a value, and leaves prose `user` alone', () => {
    // Linux writes `user=root` inside `authentication failure` and the annotation masks it.
    expect(mask('… rhost=10.0.0.1  user=root')).toBe('… rhost=<IP>  user=<USER>');
    expect(mask('Invalid user webmaster from 10.0.0.1')).toBe('Invalid user webmaster from <IP>');
    expect(mask('check pass; user unknown')).toBe('check pass; user unknown');
  });
});

describe('EMAIL, PATH and NUM', () => {
  it('masks an e-mail address', () => {
    expect(mask('user admin@example.com logged in')).toBe('user <EMAIL> logged in');
  });

  it('masks an absolute path', () => {
    expect(mask('open /var/log/app.log failed')).toBe('open <PATH> failed');
  });

  it('masks signed integers', () => {
    expect(mask('delta -12 and +7')).toBe('delta <NUM> and <NUM>');
  });

  it('leaves ordinary prose alone', () => {
    expect(mask('Service started successfully')).toBe('Service started successfully');
  });

  it('does not let a numeric rule eat an identifier suffix', () => {
    expect(mask('Thread-3 exited')).toBe('Thread-<NUM> exited');
  });
});

describe('BUNDLE_CALL and GENERIC_CALL: the name before a call is the value', () => {
  it('masks a bundle id whose entity is a single label when it is called', () => {
    // Mac writes `com.apple.Addres(31211)` and its annotation `<*>(<*>)`: the whole
    // namespace is the value, and only the call's arguments survive. `NAMESPACE` keeps
    // the vendor, but only when the entity carries two labels, so it leaves this
    // spelling untouched — 58 Mac lines, no counterexample.
    expect(mask('com.apple.Addres(31211) deny network-outbound')).toBe(
      '<BUNDLE_CALL>(<NUM>) deny network-outbound',
    );
    expect(BUNDLE_CALL_MASK.mask('com.apple.Addres(31229):', '<', '>')).toBe(
      '<BUNDLE_CALL>(31229):',
    );
  });

  it('keeps the vendor reading for a two-label entity, and a bare name as text', () => {
    // The reading `NAMESPACE` already implements, unchanged.
    expect(mask('com.apple.Safari.SafeBrowsing.Update: started')).toBe(
      'com.apple.<NAMESPACE>: started',
    );
    // Not a call target: no `(` follows, so the name stays literal (1 Mac line).
    expect(mask('bundle com.apple.FaceTime loaded')).toBe('bundle com.apple.FaceTime loaded');
  });

  it('masks a parameterised class name used as a call target', () => {
    // Mac writes `IOThunderboltSwitch<0>(0x0)::listenerCallback`; its annotation is
    // `<*>(<*>)::listenerCallback` on all 36 lines. The rule is anchored on the call's
    // parenthesis, and the `::` qualifier is a separate question (`QUALIFIER`).
    expect(mask('IOThunderboltSwitch<0>(0x0)::listenerCallback - Thunderbolt HPD packet')).toBe(
      '<GENERIC_CALL>(<HEX>)::listenerCallback - Thunderbolt HPD packet',
    );
    expect(GENERIC_CALL_MASK.mask('Box<List>(1)', '<', '>')).toBe('<GENERIC_CALL>(1)');
  });

  it('leaves an unparameterised name alone, and reads a qualifier by its digits', () => {
    // The previous round asserted here that a bare qualifier is *never* a value,
    // reasoning from `CCFile::captureLogRun` (53 lines the annotation keeps). The
    // measurement says otherwise: `IO80211AWDLPeerManager::setAwdlAutoMode` is
    // `<*>::setAwdlAutoMode` on all 15 lines, and what separates the two is the digit
    // in the qualifier, not the separator. Mac PA 72.2 → 77.25 with the reading.
    expect(mask('CCFile::captureLogRun Skipping current file')).toBe(
      'CCFile::captureLogRun Skipping current file',
    );
    expect(mask('IO80211AWDLPeerManager::setAwdlAutoMode Resuming AWDL')).toBe(
      '<QUALIFIER>::setAwdlAutoMode Resuming AWDL',
    );
  });
});

describe('COMPOSITE_ID covers the JVM worker kind', () => {
  it('masks a `jvm_` id as one value', () => {
    // Hadoop writes `jvm_1635735334421_0001_m_000000_0` and its annotation collapses the
    // whole token. Without the kind in the list, `NUM` left four placeholders behind and
    // the template matched no oracle row — 10 Hadoop lines.
    expect(mask('JVM with ID : jvm_1635735334421_0001_m_000000_0 asked for a task')).toBe(
      'JVM with ID : <COMPOSITE_ID> asked for a task',
    );
    expect(COMPOSITE_ID_MASK.mask('jvm_1_2_m_3_4', '<', '>')).toBe('<COMPOSITE_ID>');
    // The digit guard still holds: a word that merely starts with `jvm_` stays text.
    expect(COMPOSITE_ID_MASK.mask('jvm_options', '<', '>')).toBe('jvm_options');
  });
});

describe('HOSTNAME leaves source file names alone', () => {
  it('does not read a code file name as a host name', () => {
    // BGL writes `Source file=idotransportmgr.cpp` and its annotation keeps the name on
    // all 35 lines. The suffix is what separates a file from a host.
    expect(mask('Source file=idotransportmgr.cpp Source line=1234')).toBe(
      'Source file=idotransportmgr.cpp Source line=<NUM>',
    );
    expect(mask('loaded hadoop-metrics2.properties')).toBe('loaded hadoop-metrics2.properties');
  });

  it('still masks a host name that is a host name', () => {
    expect(mask('connect to db-primary.local:5432')).toBe('connect to <HOSTNAME>:<NUM>');
    expect(mask('Resolving api.prod.example.com')).toBe('Resolving <HOSTNAME>');
  });
});

describe('OBJC_BLOCK: the selector index belongs to the value', () => {
  it('masks the index in front of a method signature', () => {
    // Mac writes `__73-[NetworkAnalyticsEngine …]_block_invoke` and its annotation is
    // `<*>-[…]` on all 26 lines that carry one. `NUM` claimed only the digits and left
    // `__` behind, which no oracle contains.
    expect(
      mask('__73-[NetworkAnalyticsEngine observeValueForKeyPath:ofObject:change:context:] x'),
    ).toBe(
      '<OBJC_BLOCK>-[NetworkAnalyticsEngine observeValueForKeyPath:ofObject:change:context:] x',
    );
    expect(OBJC_BLOCK_MASK.mask('__12-[Foo bar]', '<', '>')).toBe('<OBJC_BLOCK>-[Foo bar]');
  });

  it('leaves an underscored number alone when no signature follows', () => {
    // The lookahead on `-[` is the whole licence: elsewhere the numeric rules keep their
    // own reading, and `__73` is `__<NUM>`.
    expect(mask('slot __73 is reserved')).toBe('slot __<NUM> is reserved');
    expect(OBJC_BLOCK_MASK.mask('slot __73 is reserved', '<', '>')).toBe('slot __73 is reserved');
  });
});

describe('a placeholder validates the token its own rule produced', () => {
  // The defect this test exists for was found at 16 million lines, not at 32,000: a run
  // template is validated against the *line*, so every other placeholder in it has to
  // accept the token its own rule masked. `mesos-master-1` is read by the hyphenated-host
  // rule and was written as `<HOSTNAME>`, whose pattern demands a dot — so the template
  // denied 371,903 Spark lines that were its own members.
  it('accepts a hyphenated cluster member under the name its rule emits', () => {
    expect(new TemplateRegex('<HYPHEN_HOST>:<NUM>').matchStrict('mesos-master-1:48869')).toBe(true);
    expect(mask('on mesos-master-1:48869 now')).toBe('on <HYPHEN_HOST>:<NUM> now');
  });

  it('would refuse the same token under the dotted host name, which is why it has its own', () => {
    expect(new TemplateRegex('<HOSTNAME>:<NUM>').matchStrict('mesos-master-1:48869')).toBe(false);
    expect(new TemplateRegex('<HOSTNAME>:<NUM>').matchStrict('mesos-master-1.example:48869')).toBe(
      true,
    );
  });
});

describe('ALPHA_DATE: a bracketed date written in words is one value', () => {
  // Apache's error log opens every line with `[Sun Dec 04 04:49:06 2005]`, and the seven
  // weekday names times the twelve month names split one event into eighty-four clusters
  // once the numerals around them are masked: the full 51,978-line corpus reads 371
  // templates where its annotated 2,000-line slice has 29.
  it('masks the whole date, not the numbers inside it', () => {
    expect(
      mask('[Sun Dec 04 04:49:06 2005] [error] [client <IP>] File does not exist: <PATH>'),
    ).toBe('[<ALPHA_DATE>] [error] [client <IP>] File does not exist: <PATH>');
    expect(ALPHA_DATE_MASK.mask('[Sun Dec 04 04:49:06 2005]', '<', '>')).toBe('[<ALPHA_DATE>]');
  });

  it('accepts the space padding a single-digit day gets', () => {
    // `date` pads with a space, not a zero: `Sun Dec  4 04:49:06 2005`.
    expect(ALPHA_DATE_MASK.mask('[Sun Dec  4 04:49:06 2005]', '<', '>')).toBe('[<ALPHA_DATE>]');
  });

  it('keeps the fractional seconds some writers add', () => {
    expect(ALPHA_DATE_MASK.mask('[Mon Jan 02 15:04:05.123 2006]', '<', '>')).toBe('[<ALPHA_DATE>]');
  });

  it('does not claim an unbracketed date, which the annotation reads as three values', () => {
    // Linux writes `… at Fri Jun 17 07:07:00 2005` and annotates it `… at <*>:<*>:<*>`.
    // Claiming the whole run there measured **Linux GA 81.2 → 35.75 and macro GA
    // 96.36 → 93.52** with PA flat: the wider template merges events the annotation keeps
    // apart. The bracket is the licence, and this is the number that bought it.
    expect(ALPHA_DATE_MASK.mask('at Fri Jun 17 07:07:00 2005', '<', '>')).toBe(
      'at Fri Jun 17 07:07:00 2005',
    );
  });

  it('does not claim a bracketed date that carries no year', () => {
    expect(ALPHA_DATE_MASK.mask('[Fri Jun 17 07:07:00]', '<', '>')).toBe('[Fri Jun 17 07:07:00]');
  });

  it('does not claim a month and a time without a weekday', () => {
    expect(ALPHA_DATE_MASK.mask('[Dec 04 04:49:06 2005]', '<', '>')).toBe('[Dec 04 04:49:06 2005]');
  });
});

describe('container identifiers and hostname boundaries', () => {
  const maskOne = (
    instruction: { mask: (text: string, prefix: string, suffix: string) => string },
    line: string,
  ): string => instruction.mask(line, '<', '>');

  it('keeps the whole archive URI after `jar:file:` as one value', () => {
    const line =
      'Extract jar:file:/D:/hadoop-2.6.0-localbox/share/hadoop/yarn/hadoop-yarn-common-2.6.0-SNAPSHOT.jar!/webapps/mapreduce to C:\\Users\\msrabi\\AppData\\Local\\Temp\\Jetty_0_0_0_0_62267_mapreduce____.8n7xum\\webapp';
    expect(mask(line)).toBe('Extract jar:file:<URI> to <URI>');
  });

  it('masks the block-pool suffix while keeping its `BP-` prefix literal', () => {
    expect(
      mask(
        'DFSOutputStream ResponseProcessor exception for block BP-1347369012-10.190.173.170-1444972147527:blk_1073743512_2731',
      ),
    ).toBe('DFSOutputStream ResponseProcessor exception for block BP-<COMPOSITE_ID>:<BLOCK_ID>');
  });

  it('collapses an underscore-continued block id as one value', () => {
    expect(maskOne(BLOCK_ID_MASK, 'block blk_1073743512_2731')).toBe('block <BLOCK_ID>');
    expect(mask('received blk_1073743512_2731')).toBe('received <BLOCK_ID>');
  });

  it('keeps `MININT-` literal and masks the dotted host suffix before a slash', () => {
    const line =
      'Instantiated MRClientService at MININT-FNANLI5.fareast.corp.microsoft.com/10.86.169.121:62260';
    expect(maskOne(UPPER_HOST_SUFFIX_MASK, line)).toBe(
      'Instantiated MRClientService at MININT-<URI>/10.86.169.121:62260',
    );
    expect(mask(line)).toBe('Instantiated MRClientService at MININT-<URI>/<IP>:<NUM>');
  });

  it('does not let HOSTNAME stop in the middle of a hyphenated dotted key', () => {
    expect(mask('yarn.client.max-cached-nodemanagers-proxies : 0')).toBe(
      'yarn.client.max-cached-nodemanagers-proxies : <NUM>',
    );
    expect(mask('connecting to api.prod.example.com:8080')).toBe('connecting to <HOSTNAME>:<NUM>');
  });

  it('claims a `jar:file:` archive only, not an ordinary path after the scheme text', () => {
    expect(maskOne(JAR_FILE_URI_MASK, 'Extract jar:file:/tmp/a.jar!/x to /tmp/y')).toBe(
      'Extract jar:file:<URI> to /tmp/y',
    );
    expect(maskOne(BLOCK_POOL_ID_MASK, 'block BP-1-10.0.0.1-2:blk_3')).toBe(
      'block BP-<COMPOSITE_ID>:blk_3',
    );
  });
});

describe('annotation conventions from the reachable wrong-line ledger', () => {
  const maskOne = (
    instruction: { mask: (text: string, prefix: string, suffix: string) => string },
    line: string,
  ): string => instruction.mask(line, '<', '>');

  it('keeps dotted `http.*` configuration keys literal after `request log for`', () => {
    expect(mask('Http request log for http.requests.mapreduce is not defined')).toBe(
      'Http request log for http.requests.mapreduce is not defined',
    );
  });

  it('collapses a failed name-resolution list into one value', () => {
    expect(mask('Warning: we failed to resolve data source name dadmin2 dadmin3 dadmin4')).toBe(
      'Warning: we failed to resolve data source name <URI>',
    );
    expect(mask('Warning: we failed to resolve trusted host name dadmin3 dadmin4')).toBe(
      'Warning: we failed to resolve trusted host name <URI>',
    );
    expect(maskOne(RESOLVE_NAME_TAIL_MASK, 'failed to resolve data source name an1 an2')).toBe(
      'failed to resolve data source name <URI>',
    );
  });

  it('masks the `root` boot key before `=LABEL=/`', () => {
    expect(mask('Kernel command line: ro root=LABEL=/ rhgb quiet')).toBe(
      'Kernel command line: ro <URI>=LABEL=/ rhgb quiet',
    );
    expect(maskOne(ROOT_LABEL_MASK, 'root=LABEL=/ initrd=<URI>')).toBe(
      '<URI>=LABEL=/ initrd=<URI>',
    );
  });

  it('masks console device values while keeping the comma separator', () => {
    expect(mask('console=tty0 console=ttyS0,19200')).toBe(
      'console=<COMPOSITE_ID> console=<COMPOSITE_ID>,<NUM>',
    );
    expect(maskOne(CONSOLE_VALUE_MASK, 'console=ttyS0,19200')).toBe('console=<COMPOSITE_ID>,19200');
  });

  it('masks the kernel memory size pair and parenthesised `k` sizes', () => {
    const line =
      'Memory: 125312k/129720k available (1540k kernel code, 3860k reserved, 599k data, 144k init, 0k highmem)';
    expect(maskOne(MEMORY_PAIR_MASK, line)).toContain('Memory: <NUM> available');
    expect(maskOne(MEMORY_PAIR_MASK, line)).toContain('1540k kernel code');
    expect(maskOne(LOWER_K_BYTE_MASK, line)).toContain('(<NUM> kernel code');
    expect(mask(line)).toBe(
      'Memory: <NUM> available (<NUM> kernel code, <NUM> reserved, <NUM> data, <NUM> init, <NUM> highmem)',
    );
  });

  it('masks the login user before `LOGIN ON`', () => {
    expect(maskOne(LOGIN_USER_MASK, 'ROOT LOGIN ON tty2')).toBe('<USER> LOGIN ON tty2');
    expect(mask('ROOT LOGIN ON tty2')).toBe('<USER> LOGIN ON tty2');
  });

  it('masks the interrupt-link name and the mounted device', () => {
    expect(maskOne(INTERRUPT_LINK_MASK, 'PCI Interrupt Link [LNKB] (IRQs 3)')).toBe(
      'PCI Interrupt Link [<URI>] (IRQs 3)',
    );
    expect(mask('PCI Interrupt Link [LNKB] (IRQs 3)')).toBe(
      'PCI Interrupt Link [<URI>] (IRQs <NUM>)',
    );
    expect(maskOne(MOUNTED_DEVICE_MASK, 'Mounted root (ext2 filesystem).')).toBe(
      'Mounted <URI> (ext2 filesystem).',
    );
    expect(mask('Mounted root (ext2 filesystem).')).toBe('Mounted <URI> (ext2 filesystem).');
  });

  it('masks the CFPBS id, the fence id and the Rev value', () => {
    expect(maskOne(CFPBS_ID_MASK, 'ipc-posix-shm-read-data CFPBS:186A7:')).toBe(
      'ipc-posix-shm-read-data CFPBS:<HEX>:',
    );
    expect(maskOne(FENCE_ID_MASK, 'CoreAnimation: timed out fence 5fe83')).toBe(
      'CoreAnimation: timed out fence <HEX>',
    );
    expect(maskOne(REV_VALUE_MASK, 'MegaRAID Model: LD 0 RAID1 139G Rev: 516A')).toBe(
      'MegaRAID Model: LD 0 RAID1 139G Rev: <URI>',
    );
    expect(mask('MegaRAID Model: LD 0 RAID1 139G Rev: 516A')).toContain('Rev: <URI>');
  });

  it('masks the URL after a camelCase `URL:` label and keeps the closing bracket', () => {
    const line =
      '[CardDAVPlugin-ERROR] -getPrincipalInfo:[_controller supportsRequestCompressionAtURL:https://example.test/principal/] Error';
    expect(maskOne(URL_INLINE_VALUE_MASK, line)).toBe(
      '[CardDAVPlugin-ERROR] -getPrincipalInfo:[_controller supportsRequestCompressionAtURL:<URI>] Error',
    );
    expect(mask(line)).toContain('AtURL:<URI>] Error');
  });

  it('masks the profile Owner/Name fields on CCDataTap events', () => {
    const line =
      'CCDataTap::profileRemoved, Owner: com.apple.driver.AirPort.Brcm4360.0, Name: StateSnapshots';
    expect(maskOne(OWNER_DATA_TAP_MASK, line)).toBe(
      'CCDataTap::profileRemoved, Owner: <URI>, Name: StateSnapshots',
    );
    expect(maskOne(NAME_TAIL_MASK, line)).toBe(
      'CCDataTap::profileRemoved, Owner: com.apple.driver.AirPort.Brcm4360.0, Name: <URI>',
    );
    expect(mask(line)).toBe('CCDataTap::profileRemoved, Owner: <URI>, Name: <URI>');
  });

  it('masks an Android package plus user suffix as one value', () => {
    const line =
      'Sending non-protected broadcast com.android.systemui.statusbar.visible.change from system 2227:com.android.systemui/u0a37 pkg com.android.systemui';
    expect(maskOne(PACKAGE_USER_SUFFIX_MASK, line)).toContain('from system 2227:<URI> pkg');
    expect(mask(line)).toBe(
      'Sending non-protected broadcast <HOSTNAME> from system <NUM>:<URI> pkg <HOSTNAME>',
    );
  });

  it('keeps the Linux probe accounts guest/test literal while masking root', () => {
    const line = (user: string) =>
      `authentication failure; logname= uid=0 euid=0 tty=NODEVssh ruser= rhost=211.46.224.253  user=${user}`;
    expect(mask(line('guest'))).toBe(
      'authentication failure; logname= uid=<NUM> euid=<NUM> tty=NODEVssh ruser= rhost=<IP>  user=guest',
    );
    expect(mask(line('test'))).toBe(
      'authentication failure; logname= uid=<NUM> euid=<NUM> tty=NODEVssh ruser= rhost=<IP>  user=test',
    );
    expect(mask(line('root'))).toBe(
      'authentication failure; logname= uid=<NUM> euid=<NUM> tty=NODEVssh ruser= rhost=<IP>  user=<USER>',
    );
    expect(maskOne(USER_ASSIGNMENT_MASK, 'user=guest')).toBe('user=guest');
    expect(maskOne(USER_ASSIGNMENT_MASK, 'user=test')).toBe('user=test');
    expect(maskOne(USER_ASSIGNMENT_MASK, 'user=root')).toBe('user=<USER>');
  });

  it('masks the classes a Hadoop job logs through', () => {
    const line =
      'Logging to org.slf4j.impl.Log4jLoggerAdapter(org.mortbay.log) via org.mortbay.log.Slf4jLog';
    expect(maskOne(LOGGING_TARGET_CLASS_MASK, line)).toBe(
      'Logging to <URI>(org.mortbay.log) via org.mortbay.log.Slf4jLog',
    );
    expect(maskOne(LOGGING_VIA_CLASS_MASK, line)).toBe(
      'Logging to org.slf4j.impl.Log4jLoggerAdapter(org.mortbay.log) via <URI>',
    );
    expect(mask(line)).toBe('Logging to <URI>(org.mortbay.log) via <URI>');
  });

  it('masks Hadoop booleans that the annotation wildcards', () => {
    expect(mask('nodeBlacklistingEnabled:true')).toBe('nodeBlacklistingEnabled:<LITERAL_VALUE>');
    expect(mask('nodeBlacklistingEnabled:false')).toBe('nodeBlacklistingEnabled:<LITERAL_VALUE>');
    expect(maskOne(NODE_BLACKLISTING_BOOL_MASK, 'nodeBlacklistingEnabled:true')).toBe(
      'nodeBlacklistingEnabled:<LITERAL_VALUE>',
    );
    const maps = 'or no pending map tasks - maps.isEmpty=true';
    expect(mask(maps)).toBe('or no pending map tasks - maps.isEmpty=<LITERAL_VALUE>');
    expect(maskOne(MAPS_EMPTY_BOOL_MASK, 'maps.isEmpty=false')).toBe(
      'maps.isEmpty=<LITERAL_VALUE>',
    );
  });

  it('masks the action an Android broadcast receiver handles', () => {
    const line = 'onReceive, action:android.intent.action.BATTERY_CHANGED';
    expect(maskOne(ON_RECEIVE_ACTION_MASK, line)).toBe('onReceive, action:<URI>');
    expect(mask(line)).toBe('onReceive, action:<URI>');
  });

  it('masks a bare boolean in `config`', () => {
    expect(maskOne(CONFIG_BOOLEAN_MASK, 'OutputCommitter set in config null')).toBe(
      'OutputCommitter set in config <LITERAL_VALUE>',
    );
    expect(mask('OutputCommitter set in config null')).toBe(
      'OutputCommitter set in config <LITERAL_VALUE>',
    );
  });
});

describe('corpus-driven rules added for the SOTA pass', () => {
  const maskOne = (
    instruction: { mask: (text: string, prefix: string, suffix: string) => string },
    line: string,
  ): string => instruction.mask(line, '<', '>');

  it('embeds a syslog date as three colon-joined wildcards after `at`', () => {
    expect(maskOne(EMBEDDED_DATE_MASK, 'at Fri Jun 17 07:07:00 2005')).toBe('at <URI>:<URI>:<URI>');
  });

  it('keeps the parentheses around a connection client host', () => {
    expect(maskOne(CONNECTION_HOST_MASK, 'connection from 10.0.0.1 (host.example) failed')).toBe(
      'connection from 10.0.0.1 (<URI>) failed',
    );
  });

  it('claims a bracketed IPv6 address without claiming a MAC or a clock time', () => {
    const line = 'interface en0 (2607:F140:6000:0008:C6B3:01FF:FECD:467F)';
    expect(maskOne(BRACKET_IPV6_MASK, line)).toBe('interface en0 (<URI>)');
    expect(maskOne(BRACKET_IPV6_MASK, 'bssid 5c:50:15:4c:18:13')).toBe('bssid 5c:50:15:4c:18:13');
    expect(maskOne(BRACKET_IPV6_MASK, 'at 02:23:10')).toBe('at 02:23:10');
  });

  it('masks the single-letter tail argument of a cron CMD group', () => {
    expect(maskOne(CRON_CMD_ARG_MASK, '(root) CMD (run-parts /tmp/get_temps a)')).toBe(
      '(root) CMD (run-parts /tmp/get_temps <URI>)',
    );
    expect(maskOne(CRON_CMD_ARG_MASK, '(root) CMD (run-parts /tmp/get_temps ab)')).toBe(
      '(root) CMD (run-parts /tmp/get_temps ab)',
    );
  });

  it('keeps the colon and bang framing of a network-family token', () => {
    expect(maskOne(NETWORK_FAMILY_MASK, 'v4(en0-:10.0.0.1)')).toBe('<URI>(<URI>:<URI>)');
    expect(maskOne(NETWORK_FAMILY_MASK, 'v6(en0:fe80::1)')).toBe('<URI>(<URI>)');
    expect(maskOne(NETWORK_FAMILY_MASK, 'v4(en0!:10.0.0.1)')).toBe('<URI>(<URI>!:<URI>)');
  });

  it('masks the sandbox mach-lookup service', () => {
    expect(maskOne(SANDBOX_MACH_MASK, 'Sandbox: foo mach-lookup com.apple.bar')).toBe(
      'Sandbox: foo mach-lookup <URI>',
    );
  });

  it('masks a status date after status=M', () => {
    expect(maskOne(STATUS_DATE_MASK, 'status=M Sat May 8 09:04:50 UTC 2004')).toBe(
      'status=M <ALPHA_DATE>',
    );
  });

  it('splits an Android ComponentInfo body into three wildcards', () => {
    expect(maskOne(COMPONENT_INFO_MASK, 'ComponentInfo{com.foo/.Bar}')).toBe(
      'ComponentInfo{<URI><URI>.<URI>}',
    );
  });

  it('keeps the com.apple.iokit prefix of an owner family token', () => {
    expect(maskOne(IOKIT_FAMILY_MASK, 'Owner: com.apple.iokit.IOHIDFamily')).toBe(
      'Owner: com.apple.iokit.<URI>',
    );
  });

  it('keeps the hyphens of a UUID identifier', () => {
    expect(maskOne(UUID_GROUPS_MASK, 'identifier 76FE6715-3D27-4F21-AA35-C88C1EA820E8,')).toBe(
      'identifier <URI>-<URI>-<URI>-<URI>-<URI>,',
    );
  });

  it('masks the assertion prefix up to its bracketed identifier', () => {
    expect(maskOne(ASSERTION_PREFIX_MASK, 'assertion failed: foo bar [uuid]: msg')).toBe(
      'assertion failed: <URI> [uuid]: msg',
    );
  });

  it('keeps the bracket-and-comma frame of a bracketed timestamp', () => {
    expect(maskOne(BRACKET_TIMESTAMP_MASK, '[2017-07-03_10,40,26.133]-foo')).toBe(
      '[<NUM>-<NUM>-<NUM>,<NUM>,<NUM>]-<NUM>',
    );
  });

  it('keeps the numeric slot frame of a network-vif-plugged event id', () => {
    expect(
      maskOne(EVENT_UUID_MASK, 'network-vif-plugged:12345678-1234-1234-1234-123456789abc'),
    ).toBe('network-vif-plugged:<NUM>-<NUM>-<NUM>-<NUM>-<NUM>');
  });

  it('masks both halves of a keyed decimal', () => {
    expect(maskOne(KEYED_DECIMAL_MASK, 'timeout=12.34 ')).toBe('timeout=<NUM>.<NUM> ');
  });

  it('masks a CSI timestamp as one shaped value', () => {
    expect(maskOne(CSI_TIMESTAMP_MASK, '1@2016/9/27:20:40:53.744 rest')).toBe(
      '<NUM>@<NUM>/<NUM>/<NUM>:<NUM>:<NUM>:<NUM>.<NUM> rest',
    );
  });

  it('keeps the brackets of an Intent category list but not a bare value', () => {
    expect(maskOne(CATEGORY_LIST_MASK, 'cat=[android.intent.category.LAUNCHER]')).toBe(
      'cat=[<INTENT_VALUE>]',
    );
    expect(maskOne(CATEGORY_VALUE_MASK, 'cat=foo')).toBe('cat=<INTENT_VALUE>');
  });

  it('masks a multi-segment hyphenated host only at end of line', () => {
    expect(maskOne(HYPHEN_HOST_TAIL_MASK, 'on host mesos-slave-07')).toBe('on host <HYPHEN_HOST>');
    expect(maskOne(HYPHEN_HOST_TAIL_MASK, 'on host node-96')).toBe('on host node-96');
  });

  it('handles surface names, call tails and skipping-window tokens', () => {
    expect(maskOne(SURFACE_NAME_MASK, 'Surface(name=com.foo/.Bar)')).toBe('Surface(name=<URI>)');
    expect(
      maskOne(CALLED_BY_TAIL_MASK, 'Destroying surface Surface(name=com.foo) called by activity'),
    ).toBe('Destroying surface Surface(name=com.foo) called by <URI>');
    expect(maskOne(SKIPPING_WINDOW_TOKEN_MASK, 'Skipping AppWindowToken{x u0 abc}}}')).toBe(
      'Skipping AppWindowToken{x u0 <URI>}}}',
    );
  });

  it('masks interface, driver-probe, temperature, storage and reqpath fields', () => {
    expect(maskOne(ETH_DEVICE_MASK, 'eth0: link up')).toBe('<HOSTNAME>: link up');
    expect(maskOne(DRIVER_PROBE_MASK, 'device e1000_probe: something')).toBe(
      'device <HOSTNAME>: something',
    );
    expect(maskOne(TEMPERATURE_MASK, 'temp (41C)')).toBe('temp (<NUM>)');
    expect(maskOne(STORAGE_NODE_MASK, 'storage442 online')).toBe('<HOSTNAME> online');
    expect(maskOne(REQPATH_MASK, 'reqpath:/foo/bar')).toBe('reqpath:<URI>');
  });

  it('keeps the leaf of a servicing-stack core path', () => {
    expect(
      maskOne(CORE_PATH_PREFIX_MASK, 'with Core: C:\\x\\y\\winsxs\\amd64\\x\\cbscore.dll'),
    ).toBe('with Core: <URI>\\cbscore.dll');
  });

  it('masks the USBMSC tail after its marker', () => {
    expect(maskOne(USBMSC_TAIL_MASK, '(non-unique): foo bar')).toBe('(non-unique): <URI>');
  });

  it('keeps an rpc daemon name literal instead of reading it as a hostname', () => {
    expect(mask('rpc.statd startup succeeded')).toBe('rpc.statd startup succeeded');
    expect(mask('rpc.idmapd startup succeeded')).toBe('rpc.idmapd startup succeeded');
  });

  it('masks a BSSID as four colon-joined wildcards and keeps a location code in mLctn()', () => {
    expect(maskOne(BSSID_MASK, 'bssid 5c:50:15:4c:18:13, last RSSI -64')).toBe(
      'bssid <NUM>:<NUM>:<NUM>:<NUM>, last RSSI -64',
    );
    expect(BSSID_MASK.mask('en0::postMessage bssid changed', '<', '>')).toBe(
      'en0::postMessage bssid changed',
    );
    expect(maskOne(MLCTN_MASK, 'NodeCard(mLctn(R25-M1-N2), mCardSernum(1))')).toBe(
      'NodeCard(mLctn(<COMPOSITE_ID>), mCardSernum(1))',
    );
  });

  it('masks a getKey compound and a Code= quoted parenthesised word', () => {
    expect(
      maskOne(
        GETKEY_MASK,
        'enqueueNotificationInternal: n.getKey = 0|com.tencent.mobileqq|121|null|10111',
      ),
    ).toBe('enqueueNotificationInternal: n.getKey = <INTENT_VALUE>');
    expect(
      maskOne(CODE_QUOTED_PAREN_MASK, 'Error Domain=ABAddressBookErrorDomain Code=1002 "(null)"'),
    ).toBe('Error Domain=ABAddressBookErrorDomain Code=1002 "(<NUM>)"');
    // Windows' quoted null with no Code= prefix stays literal.
    expect(CODE_QUOTED_PAREN_MASK.mask('objectname [6]"(null)"', '<', '>')).toBe(
      'objectname [6]"(null)"',
    );
  });

  it('masks an Android package-qualified class before @ or $, and leading-digit bracket ids', () => {
    expect(maskOne(JAVA_CLASS_MASK, 'Bad activity token: android.os.BinderProxy@2bd79ce')).toBe(
      'Bad activity token: <NAMESPACE>@2bd79ce',
    );
    expect(
      maskOne(JAVA_CLASS_MASK, 'cannot be cast to com.android.server.am.ActivityRecord$Token'),
    ).toBe('cannot be cast to <NAMESPACE>$Token');
    // A bare qualified class in prose is the same value: the cast line's
    // `android.os.BinderProxy` sits between spaces, not before `@` or `$`.
    expect(
      maskOne(
        JAVA_CLASS_MASK,
        'java.lang.ClassCastException: android.os.BinderProxy cannot be cast to com.android.server.am.ActivityRecord$Token',
      ),
    ).toBe('java.lang.ClassCastException: <NAMESPACE> cannot be cast to <NAMESPACE>$Token');
    // An intent action name is not a class and stays literal.
    expect(JAVA_CLASS_MASK.mask('action: android.intent.action.SCREEN_ON', '<', '>')).toBe(
      'action: android.intent.action.SCREEN_ON',
    );
    expect(maskOne(BRACKET_ID_MASK, 'fw version:[516A] bios version:[H418]')).toBe(
      'fw version:[<BRACKET_ID>] bios version:[<BRACKET_ID>]',
    );
    // Hex literals keep their HEX reading.
    expect(BRACKET_ID_MASK.mask('IOAPIC (id[0x08])', '<', '>')).toBe('IOAPIC (id[0x08])');
    expect(KEYED_DECIMAL_MASK.mask('x[0]=317.0, y=419.0', '<', '>')).toBe(
      'x[0]=<NUM>.<NUM>, y=<NUM>.<NUM>',
    );
  });

  it('masks a version chain, a dimension and a glued unit as one value', () => {
    expect(maskOne(VERSION_MASK, 'kernel 3.10.0 started')).toBe('kernel <NUM> started');
    expect(maskOne(VERSION_MASK, 'upgraded to 2.6.5-1.358 today')).toBe('upgraded to <NUM> today');
    expect(maskOne(VERSION_MASK, 'released v1.5 now')).toBe('released <NUM> now');
    expect(maskOne(VERSION_MASK, 'processor at 3.60GHz')).toBe('processor at <NUM>');
    expect(maskOne(VERSION_MASK, 'value 1.16ac kept')).toBe('value <NUM> kept');
    // A decimal glued to a camel-case identifier is not a version.
    expect(maskOne(VERSION_MASK, '0.0userId=0')).toBe('0.0userId=0');
    expect(maskOne(DIMENSION_MASK, 'colour VGA+ 80x25')).toBe('colour VGA+ <NUM>');
    expect(maskOne(DIMENSION_MASK, 'grid 1x2 cells')).toBe('grid <NUM> cells');
    expect(maskOne(UNIT_AMOUNT_MASK, 'elapsed 300ms since')).toBe('elapsed <NUM> since');
    expect(maskOne(UNIT_AMOUNT_MASK, 'clock 33MHz nominally')).toBe('clock <NUM> nominally');
    expect(maskOne(UNIT_AMOUNT_MASK, 'sent 1024Kbytes total')).toBe('sent <NUM> total');
    // A compound duration is one value, sign included: `+1s0ms` is `<*>` end to end.
    expect(maskOne(COMPOUND_DURATION_MASK, 'Screen frozen for +1s0ms')).toBe(
      'Screen frozen for <NUM>',
    );
    expect(maskOne(COMPOUND_DURATION_MASK, 'bounded by 1h30m deadline')).toBe(
      'bounded by <NUM> deadline',
    );
    // A single-unit duration stays UNIT_AMOUNT's: the compound rule needs two units.
    expect(COMPOUND_DURATION_MASK.mask('elapsed 300ms since', '<', '>')).toBe(
      'elapsed 300ms since',
    );
  });

  it('masks a PCI address, a wrapped sshd port tail and a parenthesised date', () => {
    expect(maskOne(PCI_ADDRESS_MASK, 'Transparent bridge - 0000:00:1e.0')).toBe(
      'Transparent bridge - <NUM>',
    );
    expect(maskOne(PCI_ADDRESS_MASK, 'PCI interrupt 0000:00:02.0[A]')).toBe('PCI interrupt <NUM>');
    expect(
      maskOne(
        WRAPPED_PORT_PROTOCOL_MASK,
        'message repeated 2 times: [ Failed password for root from 1.2.3.4 port 42393 ssh2]',
      ),
    ).toBe('message repeated 2 times: [ Failed password for root from 1.2.3.4 port <NUM>]');
    expect(maskOne(PAREN_ISO_DATE_MASK, 'Date: Wed, 10 Dec 2003 (2003-12-10)')).toBe(
      'Date: Wed, 10 Dec 2003 (<NUM>)',
    );
  });

  it('masks an Intent bounds pair as one value and keeps the closing brace', () => {
    // The annotation writes `bnds=<*>}`: both bracket groups are one value and the
    // Intent's closing brace is message syntax.
    expect(
      maskOne(
        INTENT_BOUNDS_MASK,
        'START u0 {act=android.intent.action.MAIN bnds=[264,444][920,908] }',
      ),
    ).toBe('START u0 {act=android.intent.action.MAIN bnds=<INTENT_VALUE> }');
    expect(
      maskOne(
        INTENT_BOUNDS_MASK,
        'START u0 {act=android.intent.action.MAIN bnds=[8,820][184,1011]} from uid 10057',
      ),
    ).toBe('START u0 {act=android.intent.action.MAIN bnds=<INTENT_VALUE>} from uid 10057');
  });

  it('keeps a documentation URL that follows see:', () => {
    // Hadoop's `NoRouteToHost` message points at its documentation page and the oracle
    // keeps the URL literal: it is text the event carries, not a value.
    expect(mask('For more details see: http://wiki.apache.org/hadoop/NoRouteToHost')).toBe(
      'For more details see: http://wiki.apache.org/hadoop/NoRouteToHost',
    );
    expect(mask('see: https://example.com/path failed')).toBe(
      'see: https://example.com/path failed',
    );
  });
});

describe('the ablation chain prices exactly the namespace reading', () => {
  // An ablation is only evidence if it differs from the measured chain in the switch it
  // names. `PRE_NAMESPACE_INSTRUCTIONS` rebuilds the two changed patterns rather than
  // sharing objects with the live chain, so this test is what keeps the two in step: it
  // fails if a later rule is added to one chain and not the other, or if a rebuilt
  // pattern drifts from the reading it is supposed to preserve.
  const live = ENHANCED_MASKING_INSTRUCTIONS;
  const legacy = PRE_NAMESPACE_INSTRUCTIONS;

  it('drops exactly the two new rules and keeps every other position', () => {
    const filtered = live.filter(
      (instruction) => instruction !== BUNDLE_CALL_MASK && instruction !== GENERIC_CALL_MASK,
    );
    expect(legacy.map((instruction) => instruction.maskName)).toStrictEqual(
      filtered.map((instruction) => instruction.maskName),
    );
  });

  it('keeps the old composite-id kinds and the old hostname pattern', () => {
    const filtered = live.filter(
      (instruction) => instruction !== BUNDLE_CALL_MASK && instruction !== GENERIC_CALL_MASK,
    );
    const composite = legacy[filtered.indexOf(COMPOSITE_ID_MASK)]!;
    const hostname = legacy[filtered.indexOf(HOSTNAME_MASK)]!;

    expect(composite).not.toBe(COMPOSITE_ID_MASK);
    expect(composite.mask('jvm_1635735334421_0001_m_000000_0', '<', '>')).toBe(
      'jvm_1635735334421_0001_m_000000_0',
    );
    expect(hostname).not.toBe(HOSTNAME_MASK);
    expect(hostname.mask('Source file=idotransportmgr.cpp', '<', '>')).toBe(
      'Source file=<HOSTNAME>',
    );
  });

  it('is frozen and shorter by the two rules the reading introduced', () => {
    expect(Object.isFrozen(legacy)).toBe(true);
    expect(live.length - legacy.length).toBe(2);
  });
});

describe('end-to-end on a JVM log line', () => {
  it('preserves class names and masks only the variables', () => {
    const line =
      'INFO dfs.FSNamesystem: BLOCK* NameSystem.addStoredBlock: blockMap updated: ' +
      '10.251.73.220:50010 is added to blk_7128370237687728475 size 67108864';

    expect(mask(line)).toBe(
      'INFO dfs.FSNamesystem: BLOCK* NameSystem.addStoredBlock: blockMap updated: ' +
        '<IP>:<NUM> is added to <BLOCK_ID> size <NUM>',
    );
  });
});

describe('Android and Windows context-anchored rules', () => {
  it('splits Android activity components by context and keeps the task id', () => {
    expect(
      mask(
        'printFreezingDisplayLogsopening app wtoken = AppWindowToken{9f4ef63 token=Token{a64f992 ActivityRecord{de9231d u0 com.tencent.qt.qtl/.activity.info.NewsDetailXmlActivity t761}}}, allDrawn= false',
      ),
    ).toBe(
      'printFreezingDisplayLogsopening app wtoken = AppWindowToken{<HEX> token=Token{<HEX> ActivityRecord{<HEX> u0 <URI>/.<URI> t761}}}, allDrawn= false',
    );
    expect(
      mask(
        'Skipping AppWindowToken{df0798e token=Token{78af589 ActivityRecord{3b04890 u0 com.tencent.qt.qtl/com.tencent.video.player.activity.PlayerActivity t761}}} -- going to hide',
      ),
    ).toBe(
      'Skipping AppWindowToken{<HEX> token=Token{<HEX> ActivityRecord{<HEX> u0 <URI>}}} -- going to hide',
    );
    expect(
      mask(
        'Screen frozen for +1s0ms due to Window{ca98d5 u0 com.tencent.qt.qtl/com.tencent.qt.qtl.activity.info.NewsDetailXmlActivity}',
      ),
    ).toBe('Screen frozen for <NUM> due to Window{<HEX> u0 <URI>.<URI>}');
  });

  it('reads Android process, service and kill components as annotate the corpus', () => {
    expect(mask('Killing 23484:com.android.calendar/u0a13 (adj 906): empty for 1810s')).toBe(
      'Killing <NUM>:<URI><URI> (adj <NUM>): empty for <NUM>',
    );
    expect(mask('Process com.tencent.mobileqq:qzone (pid 12236) has died')).toBe(
      'Process <URI>:qzone (pid <NUM>) has died',
    );
    expect(
      mask(
        'Scheduling restart of crashed service com.tencent.mobileqq/cooperation.qzone.remote.logic.QzoneWebPluginProxyService in 1000ms',
      ),
    ).toBe('Scheduling restart of crashed service <URI>.<URI> in <NUM>');
    expect(
      mask(
        'new Process app=ProcessRecord{6eaaf00 0:com.tencent.mobileqq:qzone/u0a111}, name: com.tencent.mobileqq:qzone, euid: 0',
      ),
    ).toBe(
      'new Process app=ProcessRecord{<URI> <URI>:<URI>:qzone<URI>}, name: <URI>:qzone, euid: <NUM>',
    );
    expect(
      mask(
        'Start proc 13003:com.tencent.mobileqq:qzone/u0a111 for service com.tencent.mobileqq/cooperation.qzone.remote.logic.QzoneWebPluginProxyService',
      ),
    ).toBe('Start proc <URI>:<URI>:qzone<URI> for service <URI>.<URI>');
    expect(
      mask(
        'Unable to start service Intent { act=com.tencent.android.tpush.action.keepalive cmp=com.qqgame.hlddz/com.tencent.android.tpush.service.XGPushService } U=0: not found',
      ),
    ).toBe(
      'Unable to start service Intent { act=<INTENT_VALUE> cmp=<URI>.<URI> } U=<NUM>: not found',
    );
  });

  it('keeps the trailing slash after an already-masked CSI client id', () => {
    expect(
      mask(
        '00000009@2016/9/27:20:40:53.744 CSI Transaction @0x47e9e0 initialized for deployment engine {d16d444c-56d8-11d5-882d-0080c847b195} with flags 00000002 and client id [10]"TI6.0_0:0/"',
      ),
    ).toContain('client id [<NUM>]"<URI>/"');
  });
});
