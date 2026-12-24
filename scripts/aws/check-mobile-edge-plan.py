#!/usr/bin/env python3
"""Mobile app (owner 14 Dec): the only changes scripts/aws/mobile-edge-infra.sh may make.

  - create aws_cognito_user_pool_client.mobile, exactly as approved (no secret; password, SRP and, since the Apple sign-in setup of 22 Dec,
    custom-auth sign-in; refresh token
    rotation with a 60-second grace; 3650 days; token revocation on; Google code flow back to the app's and the preview APK's schemes only);
  - create aws_cloudfront_cache_policy.mobile_api (Authorization and x-sns-viewer-host in the key, no cookies, all query
    strings, TTL 0/0/300);
  - update aws_cloudfront_distribution.app in place, adding only a last /api/mobile/* behavior (all methods,
    https-only, the mobile_api policy, the AllViewerExceptHostHeader origin request policy, the canonical-host function);
  - update aws_wafv2_web_acl.edge in place: PerIpRateLimit gains only the "no bearer token" exclusion, the body-XSS block
    gains only the exact mobile text-route exemption, and PerBearerRateLimit is added; every other rule and setting
    stays exactly as it is.
After that first apply (PerBearerRateLimit already live), the one change it may make is batch 2 of the Jan 2027 route
plan: the body-XSS exemption's exact paths move from PREVIOUS_MOBILE_TEXT_PATHS_REGEX to MOBILE_TEXT_PATHS_REGEX (adding
profile and support, and batch 8's learn/answers; one change, owner 22 Dec); every rule, and the rest of that exemption, stays exactly as it is.
Everything else in the plan must be a no-op. Prints addresses, actions and true/false only; never a value from state.
"""
import json
import sys

CLIENT = 'aws_cognito_user_pool_client.mobile'
POLICY = 'aws_cloudfront_cache_policy.mobile_api'
DISTRIBUTION = 'aws_cloudfront_distribution.app'
WAF = 'aws_wafv2_web_acl.edge'
ALLOWED = {CLIENT: ['create'], POLICY: ['create'], DISTRIBUTION: ['update'], WAF: ['update']}

MOBILE_PATH = '/api/mobile/*'
ALB_ORIGIN = 'sea-n-shore-staging-alb'
ALL_VIEWER_EXCEPT_HOST = 'b689b0a8-53d0-40ab-baf2-68738e2966ac'
FUNCTION_ARN = 'arn:aws:cloudfront::310356785722:function/sea-n-shore-staging-canonical-host-redirect'
ALL_METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT']
APP_CALLBACK = 'net.seanshore.app://auth/callback'
# The staff test APK (owner 14 Dec): its own app id, so the store id stays free.
PREVIEW_CALLBACK = 'net.seanshore.app.preview://auth/callback'
APP_CALLBACKS = sorted([APP_CALLBACK, PREVIEW_CALLBACK])

IP_RULE = 'PerIpRateLimit'
XSS_RULE = 'BlockManagedBodyXssExceptProfileMedia'
BEARER_RULE = 'PerBearerRateLimit'


def _bearer_match():
    return {'byte_match_statement': [{
        'field_to_match': [{'single_header': [{'name': 'authorization'}]}],
        'positional_constraint': 'STARTS_WITH',
        'search_string': 'bearer ',
        'text_transformation': [{'priority': 0, 'type': 'LOWERCASE'}],
    }]}


def _exact(field, value):
    return {'byte_match_statement': [{
        'field_to_match': [field],
        'positional_constraint': 'EXACTLY',
        'search_string': value,
        'text_transformation': [{'priority': 0, 'type': 'NONE'}],
    }]}


# PerIpRateLimit: one more statement in its scope-down and_statement.
IP_BEARER_EXCLUSION = {'not_statement': [{'statement': [_bearer_match()]}]}
# The app's exact text paths (POST, JSON, bearer token). Batches 2 and 8 of the Jan 2027 route plan add profile,
# support and learn/answers (one firewall change, owner 22 Dec).
MOBILE_TEXT_PATHS_REGEX = '^/api/mobile/v1/(messages|reports|posts|comments|account/delete|profile|support|learn/answers)$'
# What an earlier apply left live: the one list this runner may move on from (exactly to the list above).
PREVIOUS_MOBILE_TEXT_PATHS_REGEX = '^/api/mobile/v1/(messages|reports|posts|comments|account/delete)$'


def _xss_mobile_exemption(regex):
    return {'not_statement': [{'statement': [{'and_statement': [{'statement': [
        _exact({'method': [{}]}, 'POST'),
        {'regex_match_statement': [{
            'field_to_match': [{'uri_path': [{}]}],
            'regex_string': regex,
            'text_transformation': [{'priority': 0, 'type': 'NONE'}],
        }]},
        _bearer_match(),
        {'byte_match_statement': [{
            'field_to_match': [{'single_header': [{'name': 'content-type'}]}],
            'positional_constraint': 'STARTS_WITH',
            'search_string': 'application/json',
            'text_transformation': [{'priority': 0, 'type': 'LOWERCASE'}],
        }]},
    ]}]}]}]}


# The body-XSS block: one more statement in its top-level and_statement.
XSS_MOBILE_EXEMPTION = _xss_mobile_exemption(MOBILE_TEXT_PATHS_REGEX)
PREVIOUS_XSS_MOBILE_EXEMPTION = _xss_mobile_exemption(PREVIOUS_MOBILE_TEXT_PATHS_REGEX)
BEARER_RULE_EXPECTED = {
    'name': BEARER_RULE,
    'priority': 23,
    'action': [{'block': [{}]}],
    'statement': [{'rate_based_statement': [{
        'aggregate_key_type': 'CUSTOM_KEYS',
        'evaluation_window_sec': 300,
        'limit': 1000,
        'custom_key': [{'header': [{'name': 'authorization', 'text_transformation': [{'priority': 0, 'type': 'NONE'}]}]}],
        'scope_down_statement': [_bearer_match()],
    }]}],
    'visibility_config': [{
        'cloudwatch_metrics_enabled': True,
        'metric_name': 'sea-n-shore-staging-bearer-rate-limit',
        'sampled_requests_enabled': True,
    }],
}


def refuse(message):
    raise SystemExit('Mobile edge plan refused: ' + message)


def compact(value):
    """Drops what the plan shows for blocks and arguments that are not set (null, '', [], {}), but keeps an empty
    block that is set (uri_path {} is [{}])."""
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            item = compact(item)
            if item is None or item == '' or item == []:
                continue
            if isinstance(item, dict) and not item and not isinstance(value.get(key), list):
                continue
            out[key] = item
        return out
    if isinstance(value, list):
        return [compact(item) for item in value if item is not None]
    return value


def first(value):
    return (value or [{}])[0] if isinstance(value, list) else (value or {})


def _known(change, key):
    unknown = change.get('after_unknown') or {}
    return unknown.get(key) is not True


def check_client(change):
    after = change.get('after') or {}
    flows = sorted(after.get('explicit_auth_flows') or [])
    rotation = first(after.get('refresh_token_rotation'))
    units = first(after.get('token_validity_units'))
    idps = sorted(after.get('supported_identity_providers') or [])
    if after.get('name') != 'sea-n-shore-staging-mobile':
        refuse('the mobile client must be named sea-n-shore-staging-mobile')
    if after.get('generate_secret') not in (False, None):
        refuse('the mobile client must have no secret')
    # Sign in with Apple (owner-approved apply, 22 Dec) added ALLOW_CUSTOM_AUTH; infra/aws/app/auth.tf declares all three.
    if flows != ['ALLOW_CUSTOM_AUTH', 'ALLOW_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH']:
        refuse('the mobile client may allow only password, SRP and Apple custom-auth sign-in')
    if rotation.get('feature') != 'ENABLED' or rotation.get('retry_grace_period_seconds') != 60:
        refuse('refresh token rotation must be ENABLED with a 60-second grace')
    if after.get('refresh_token_validity') != 3650 or units.get('refresh_token') != 'days':
        refuse('the refresh token validity must be 3650 days')
    if after.get('access_token_validity') != 60 or after.get('id_token_validity') != 60 or units.get('access_token') != 'minutes' or units.get('id_token') != 'minutes':
        refuse('access and ID tokens must last 60 minutes')
    if after.get('enable_token_revocation') is not True or after.get('prevent_user_existence_errors') != 'ENABLED':
        refuse('token revocation and user-existence protection must be on')
    if sorted(after.get('callback_urls') or []) != APP_CALLBACKS or (after.get('logout_urls') or []) != []:
        refuse('Google sign-in may return only to ' + ' and '.join(APP_CALLBACKS))
    if after.get('allowed_oauth_flows') != ['code'] or after.get('allowed_oauth_flows_user_pool_client') is not True:
        refuse('only the authorization code flow is allowed')
    if sorted(after.get('allowed_oauth_scopes') or []) != ['aws.cognito.signin.user.admin', 'email', 'openid', 'profile']:
        refuse('the OAuth scopes must be the web client\'s')
    if idps not in (['COGNITO'], ['COGNITO', 'Google']):
        refuse('the identity providers may be only Cognito and Google')
    print('MOBILE_CLIENT_PLANNED=create|no-secret|password,srp|rotation=60|refresh=3650d|callback=app,preview')


def check_policy(change):
    after = change.get('after') or {}
    params = first(after.get('parameters_in_cache_key_and_forwarded_to_origin'))
    cookies = first(params.get('cookies_config'))
    headers = first(params.get('headers_config'))
    header_items = sorted(first(headers.get('headers')).get('items') or [])
    queries = first(params.get('query_strings_config'))
    if (
        after.get('name') != 'sea-n-shore-staging-mobile-api'
        or (after.get('min_ttl'), after.get('default_ttl'), after.get('max_ttl')) != (0, 0, 300)
        or cookies.get('cookie_behavior') != 'none'
        or headers.get('header_behavior') != 'whitelist'
        or header_items != ['Authorization', 'x-sns-viewer-host']
        or queries.get('query_string_behavior') != 'all'
        or params.get('enable_accept_encoding_brotli') is not True
        or params.get('enable_accept_encoding_gzip') is not True
    ):
        refuse('the mobile API cache policy must key on Authorization and x-sns-viewer-host only, all query strings, no cookies, TTL 0/0/300')
    print('MOBILE_API_CACHE_POLICY_PLANNED=create|Authorization,x-sns-viewer-host|ttl=0/0/300')


# Computed or provider-filled fields of a behavior, never set in edge.tf.
BEHAVIOR_COMPUTED = {'default_ttl', 'max_ttl', 'min_ttl', 'grpc_config', 'cache_policy_id'}


def check_distribution(change):
    before, after = change.get('before') or {}, change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    changed = sorted(
        key for key in set(before) | set(after)
        if key not in ('ordered_cache_behavior', 'tags', 'tags_all')
        and unknown.get(key) is not True
        and compact(before.get(key)) != compact(after.get(key))
    )
    if changed:
        refuse('the distribution may change only its ordered behaviors, not: ' + ','.join(changed))
    old, new = before.get('ordered_cache_behavior') or [], after.get('ordered_cache_behavior') or []
    if len(new) != len(old) + 1:
        refuse('exactly one ordered behavior may be added')
    strip = lambda b: compact({k: v for k, v in b.items() if k not in BEHAVIOR_COMPUTED or k == 'cache_policy_id'})
    if [strip(b) for b in new[:-1]] != [strip(b) for b in old]:
        refuse('the existing ordered behaviors must stay exactly as they are, in order')
    behavior = new[-1]
    behavior_unknown = (unknown.get('ordered_cache_behavior') or [])
    behavior_unknown = behavior_unknown[-1] if isinstance(behavior_unknown, list) and behavior_unknown else {}
    association = behavior.get('function_association') or []
    if (
        behavior.get('path_pattern') != MOBILE_PATH
        or behavior.get('target_origin_id') != ALB_ORIGIN
        or behavior.get('viewer_protocol_policy') != 'https-only'
        or sorted(behavior.get('allowed_methods') or []) != ALL_METHODS
        or sorted(behavior.get('cached_methods') or []) != ['GET', 'HEAD']
        or behavior.get('compress') is not True
        or behavior.get('origin_request_policy_id') != ALL_VIEWER_EXCEPT_HOST
        or behavior.get('lambda_function_association')
        or behavior.get('trusted_key_groups') or behavior.get('trusted_signers')
        or len(association) != 1
        or association[0].get('event_type') != 'viewer-request'
        or association[0].get('function_arn') != FUNCTION_ARN
    ):
        refuse('the new behavior must be /api/mobile/* to the ALB: all methods, https-only, compressed, AllViewerExceptHostHeader, the canonical-host function, nothing else')
    # The mobile_api policy is created in the same plan, so its id is unknown until the apply.
    if behavior.get('cache_policy_id') not in (None, '') or behavior_unknown.get('cache_policy_id') is not True:
        refuse('the new behavior must use the mobile_api cache policy created by this plan')
    print('APP_DISTRIBUTION_PLANNED=update|+/api/mobile/*|https-only|all-methods|mobile_api')


def _rules(state):
    rules = {}
    for rule in state.get('rule') or []:
        name = rule.get('name')
        if name in rules:
            refuse('duplicate WAF rule ' + str(name))
        rules[name] = compact(rule)
    return rules


def _without_last(statements, expected_last, what):
    if not statements or statements[-1] != expected_last:
        refuse(what + ' must end with exactly the mobile statement')
    return statements[:-1]


def check_waf(change):
    before, after = change.get('before') or {}, change.get('after') or {}
    unknown = change.get('after_unknown') or {}
    changed = sorted(
        key for key in set(before) | set(after)
        if key not in ('rule', 'capacity', 'lock_token', 'tags', 'tags_all')
        and unknown.get(key) is not True
        and compact(before.get(key)) != compact(after.get(key))
    )
    if changed:
        refuse('the web ACL may change only its rules, not: ' + ','.join(changed))
    old, new = _rules(before), _rules(after)
    if BEARER_RULE in old:
        check_waf_text_paths(old, new)
        return
    if set(new) != set(old) | {BEARER_RULE}:
        refuse('the web ACL must keep its rules and add only ' + BEARER_RULE)
    if new[BEARER_RULE] != BEARER_RULE_EXPECTED:
        refuse(BEARER_RULE + ' must be exactly 1,000 requests per 5 minutes per bearer token, bearer requests only')
    for name in sorted(set(old) - {IP_RULE, XSS_RULE}):
        if new[name] != old[name]:
            refuse('rule ' + name + ' must not change')
    if IP_RULE not in old or XSS_RULE not in old:
        refuse('the web ACL must have ' + IP_RULE + ' and ' + XSS_RULE)

    ip_old, ip_new = old[IP_RULE], json.loads(json.dumps(new[IP_RULE]))
    try:
        scope = first(first(first(ip_new['statement'])['rate_based_statement'])['scope_down_statement'])
        statements = first(scope['and_statement'])['statement']
    except (KeyError, TypeError):
        refuse(IP_RULE + ' must keep its scope-down and_statement')
    first(scope['and_statement'])['statement'] = _without_last(statements, IP_BEARER_EXCLUSION, IP_RULE + "'s scope-down")
    if ip_new != ip_old:
        refuse(IP_RULE + ' may only add the bearer-token exclusion')

    xss_old, xss_new = old[XSS_RULE], json.loads(json.dumps(new[XSS_RULE]))
    try:
        top = first(first(xss_new['statement'])['and_statement'])
        statements = top['statement']
    except (KeyError, TypeError):
        refuse(XSS_RULE + ' must keep its and_statement')
    top['statement'] = _without_last(statements, XSS_MOBILE_EXEMPTION, XSS_RULE)
    if xss_new != xss_old:
        refuse(XSS_RULE + ' may only add the exact mobile text-route exemption')
    print('WAF_PLANNED=update|+PerBearerRateLimit|PerIpRateLimit+bearer-exclusion|body-xss+mobile-exemption|other-rules-unchanged')


def check_waf_text_paths(old, new):
    """After the first apply: only the exemption's path list may move, from the previous list to the current one."""
    if set(new) != set(old):
        refuse('the web ACL must keep exactly its rules')
    for name in sorted(set(old) - {XSS_RULE}):
        if new[name] != old[name]:
            refuse('rule ' + name + ' must not change')
    if XSS_RULE not in old:
        refuse('the web ACL must have ' + XSS_RULE)
    xss_old, xss_new = json.loads(json.dumps(old[XSS_RULE])), json.loads(json.dumps(new[XSS_RULE]))
    try:
        top_old = first(first(xss_old['statement'])['and_statement'])
        top_new = first(first(xss_new['statement'])['and_statement'])
        statements_old, statements_new = top_old['statement'], top_new['statement']
    except (KeyError, TypeError):
        refuse(XSS_RULE + ' must keep its and_statement')
    top_old['statement'] = _without_last(statements_old, PREVIOUS_XSS_MOBILE_EXEMPTION, XSS_RULE + ' (live)')
    top_new['statement'] = _without_last(statements_new, XSS_MOBILE_EXEMPTION, XSS_RULE)
    if xss_new != xss_old:
        refuse(XSS_RULE + ' may only change the mobile text-route paths')
    print('WAF_PLANNED=update|body-xss-mobile-paths+profile+support+learn-answers|other-rules-unchanged')


def main(path):
    plan = json.load(open(path))
    changes = [r for r in plan.get('resource_changes', []) if r.get('mode') != 'data' and r['change']['actions'] != ['no-op']]
    if not changes:
        print('MOBILE_EDGE_PLAN=NO_CHANGES')
        return
    seen = {}
    for r in changes:
        address, actions = r['address'], r['change']['actions']
        print(f"MOBILE_EDGE_CHANGE={address}|{','.join(actions)}")
        if address not in ALLOWED:
            refuse(f'unexpected change {address} {actions}')
        if actions != ALLOWED[address]:
            refuse(f"{address} may only be {ALLOWED[address][0]}d, not {actions}")
        seen[address] = r['change']
    # All four together, or (after a partial apply) whatever is left of them.
    if CLIENT in seen:
        check_client(seen[CLIENT])
    if POLICY in seen:
        check_policy(seen[POLICY])
    if DISTRIBUTION in seen:
        if POLICY not in seen:
            refuse('the /api/mobile/* behavior is added only together with its cache policy')
        check_distribution(seen[DISTRIBUTION])
    elif POLICY in seen:
        refuse('the mobile API cache policy is created only together with the /api/mobile/* behavior')
    if WAF in seen:
        check_waf(seen[WAF])
    print('MOBILE_EDGE_PLAN=CHANGES')
    print('MOBILE_EDGE_PLAN_CHANGES=' + str(len(changes)))


if __name__ == '__main__':
    main(sys.argv[1])
