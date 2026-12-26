#!/usr/bin/env python3
"""Classifies a targeted Terraform plan for the realtime Lambdas (Round ARCH broadcast fix, Phase 5).

Accepts only:
  - no change at all (REALTIME_FANOUT_PLAN=NO_CHANGES), or
  - any of the listed Lambdas updated in place with new code and/or (Phase 5) its reserved concurrency set to exactly
    the expected value, and nothing else, and/or the fan-out role policy updated in place
    whose only difference is the removal of one named statement, and/or (Phase 5) the realtime EventBridge rule
    updated in place whose only difference is its detail-type list gaining exactly the expected types
    (REALTIME_FANOUT_PLAN=CODE_AND_POLICY_UPDATE).
Owner, 26 Dec 2026 (ping answer): also the $default route updated in place whose only difference is
route_response_selection_expression becoming "$default", and/or its route response created with key "$default" and
nothing else (REALTIME_FANOUT_ROUTE_RESPONSE=added).
The listed archive data sources may be read. Anything else exits non-zero with the reason.

Usage: check-realtime-fanout-plan.py PLAN_JSON LAMBDA_ADDRESSES POLICY_ADDRESS ARCHIVE_ADDRESSES REMOVED_SID \
         [RULE_ADDRESS ADDED_TYPES_JSON [RESERVED_JSON [ROUTE_ADDRESS ROUTE_RESPONSE_ADDRESS]]]
  (RESERVED_JSON maps a Lambda address to its expected reserved concurrency)
  (LAMBDA_ADDRESSES and ARCHIVE_ADDRESSES are comma-separated)
"""
import json
import sys

# What AWS derives from new code; any other Lambda attribute changing refuses.
LAMBDA_CODE_ATTRIBUTES = {'source_code_hash', 'code_sha256', 'last_modified', 'qualified_arn', 'qualified_invoke_arn', 'version'}


def refuse(message):
    raise SystemExit(f'Refusing: {message}')


def has_unknown(value):
    """True only when a leaf is true. Terraform describes nested blocks in after_unknown with placeholders such as
    [{}] or [false] even when nothing in them is unknown (first plan run 42457216357), so truthiness is not enough."""
    if value is True:
        return True
    if isinstance(value, dict):
        return any(has_unknown(v) for v in value.values())
    if isinstance(value, list):
        return any(has_unknown(v) for v in value)
    return False


def statements(policy_text):
    document = json.loads(policy_text)
    items = document.get('Statement', [])
    return [items] if isinstance(items, dict) else items


def environment_names(change):
    """Names (never values) of the environment variables that differ or are unknown, for a refusal message."""
    def variables(side):
        blocks = (change.get(side) or {}).get('environment') or [{}]
        return (blocks[0] or {}).get('variables') or {} if isinstance(blocks, list) and blocks else {}
    before, after = variables('before'), variables('after')
    unknown_blocks = (change.get('after_unknown') or {}).get('environment') or [{}]
    unknown = (unknown_blocks[0] or {}).get('variables') if isinstance(unknown_blocks, list) and unknown_blocks else None
    unknown_names = set(unknown) if isinstance(unknown, dict) else ({'(all)'} if unknown is True else set())
    return sorted({k for k in set(before) | set(after) if before.get(k) != after.get(k)} | {k for k in unknown_names if k == '(all)' or has_unknown(unknown.get(k))})


def check_lambda(change, expected_reserved=None, address='the Lambda'):
    if change['actions'] != ['update']:
        refuse(f"the Lambda {change['actions']} is not an in-place update")
    before, after = change.get('before') or {}, change.get('after') or {}
    unknown = {k for k, v in (change.get('after_unknown') or {}).items() if has_unknown(v)}
    changed = {k for k in set(before) | set(after) if before.get(k) != after.get(k)} | unknown
    allowed = set(LAMBDA_CODE_ATTRIBUTES)
    if 'reserved_concurrent_executions' in changed:
        if expected_reserved is None or 'reserved_concurrent_executions' in unknown or after.get('reserved_concurrent_executions') != expected_reserved:
            refuse(f"the Lambda's reserved concurrency becomes {after.get('reserved_concurrent_executions')}, expected {expected_reserved}")
        allowed.add('reserved_concurrent_executions')
    if not changed & {'source_code_hash', 'reserved_concurrent_executions'}:
        refuse('the Lambda update does not change its code')
    extra = sorted(changed - allowed)
    if extra:
        detail = f" (environment variable names: {environment_names(change)})" if 'environment' in extra else ''
        refuse(f'the Lambda update changes more than its code: {extra} on {address}{detail}')
    return after.get('reserved_concurrent_executions') if 'reserved_concurrent_executions' in changed else None


def check_policy(change, removed_sid):
    if change['actions'] != ['update']:
        refuse(f"the role policy {change['actions']} is not an in-place update")
    before, after = change.get('before') or {}, change.get('after') or {}
    if any(has_unknown(v) for v in (change.get('after_unknown') or {}).values()):
        refuse('the role policy update has unknown values')
    changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
    if changed != ['policy']:
        refuse(f'attributes other than the policy document change: {changed}')
    old, new = statements(before['policy']), statements(after['policy'])
    removed = [s for s in old if s not in new]
    added = [s for s in new if s not in old]
    if added:
        refuse(f"the policy adds or changes statements: {[s.get('Sid') for s in added]}")
    if [s.get('Sid') for s in removed] != [removed_sid]:
        refuse(f"the policy removes {[s.get('Sid') for s in removed]}, expected exactly ['{removed_sid}']")
    if [s for s in old if s.get('Sid') != removed_sid] != new:
        refuse('the remaining statements differ or are reordered')


def check_rule(change, expected_added):
    if change['actions'] != ['update']:
        refuse(f"the realtime rule {change['actions']} is not an in-place update")
    before, after = change.get('before') or {}, change.get('after') or {}
    if any(has_unknown(v) for v in (change.get('after_unknown') or {}).values()):
        refuse('the realtime rule update has unknown values')
    changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
    if changed != ['event_pattern']:
        refuse(f'attributes other than the rule pattern change: {changed}')
    old, new = json.loads(before['event_pattern']), json.loads(after['event_pattern'])
    if set(old) != set(new) or any(old[k] != new[k] for k in old if k != 'detail-type'):
        refuse('the rule pattern changes more than its detail-type list')
    old_types, new_types = set(old.get('detail-type', [])), set(new.get('detail-type', []))
    if old_types - new_types:
        refuse(f'the rule update would drop {sorted(old_types - new_types)}')
    if new_types - old_types != set(expected_added):
        refuse(f'the rule update adds {sorted(new_types - old_types)}, expected exactly {sorted(expected_added)}')
    return sorted(new_types - old_types)


def check_route(change):
    if change['actions'] != ['update']:
        refuse(f"the $default route {change['actions']} is not an in-place update")
    before, after = change.get('before') or {}, change.get('after') or {}
    if any(has_unknown(v) for v in (change.get('after_unknown') or {}).values()):
        refuse('the $default route update has unknown values')
    changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
    if changed != ['route_response_selection_expression'] or after.get('route_response_selection_expression') != '$default':
        refuse(f'the $default route update changes {changed}, expected only route_response_selection_expression to "$default"')


def check_route_response(change):
    if change['actions'] != ['create']:
        refuse(f"the route response {change['actions']} is not a create")
    after = change.get('after') or {}
    unknown = sorted(k for k, v in (change.get('after_unknown') or {}).items() if has_unknown(v))
    if unknown != ['id']:
        refuse(f'the route response has unknown values other than its id: {unknown}')
    if after.get('route_response_key') != '$default':
        refuse(f"the route response key is {after.get('route_response_key')}, expected $default")
    if after.get('model_selection_expression') or after.get('response_models'):
        refuse('the route response sets models')


def main(argv):
    plan_path, lambda_list, policy_address, archive_list, removed_sid, *rule_args = argv[1:]
    rule_address, expected_added = (rule_args[0], json.loads(rule_args[1])) if len(rule_args) >= 2 else (None, [])
    expected_reserved = json.loads(rule_args[2]) if len(rule_args) >= 3 else {}
    route_address, route_response_address = (rule_args[3], rule_args[4]) if len(rule_args) >= 5 else (None, None)
    lambda_addresses = [a for a in lambda_list.split(',') if a]
    archive_addresses = {a for a in archive_list.split(',') if a}
    with open(plan_path) as f:
        plan = json.load(f)
    changes = []
    for resource in plan.get('resource_changes', []):
        actions = resource.get('change', {}).get('actions')
        if actions == ['no-op']:
            continue
        if resource['address'] in archive_addresses and actions == ['read']:
            continue
        changes.append(resource)
    if not changes:
        print('REALTIME_FANOUT_PLAN=NO_CHANGES')
        return 0
    by_address = {}
    for resource in changes:
        allowed = (*lambda_addresses, policy_address, *((rule_address,) if rule_address else ()),
                   *((route_address, route_response_address) if route_address else ()))
        if resource['address'] not in allowed or resource['address'] in by_address:
            refuse('the plan changes ' + ', '.join(f"{c['address']} {c['change']['actions']}" for c in changes))
        by_address[resource['address']] = resource['change']
    reserved = {}
    for address in lambda_addresses:
        if address in by_address:
            value = check_lambda(by_address[address], expected_reserved.get(address), address)
            if value is not None:
                reserved[address] = value
    if policy_address in by_address:
        check_policy(by_address[policy_address], removed_sid)
    added = check_rule(by_address[rule_address], expected_added) if rule_address in by_address else []
    if route_address in by_address:
        check_route(by_address[route_address])
    if route_response_address in by_address:
        check_route_response(by_address[route_response_address])
    print('REALTIME_FANOUT_PLAN=CODE_AND_POLICY_UPDATE')
    print('REALTIME_FANOUT_RULE_ADDS=' + (json.dumps(added) if added else 'none'))
    code_changes = [a for a in lambda_addresses if a in by_address and (by_address[a].get('before') or {}).get('source_code_hash') != (by_address[a].get('after') or {}).get('source_code_hash')]
    print('REALTIME_FANOUT_CODE_CHANGES=' + (','.join(code_changes) or 'none'))
    print('REALTIME_FANOUT_RESERVED=' + (json.dumps(reserved, sort_keys=True) if reserved else 'none'))
    print('REALTIME_FANOUT_POLICY_REMOVES=' + (removed_sid if policy_address in by_address else 'none'))
    print('REALTIME_FANOUT_ROUTE_RESPONSE=' + ('added' if route_response_address in by_address else 'none'))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
