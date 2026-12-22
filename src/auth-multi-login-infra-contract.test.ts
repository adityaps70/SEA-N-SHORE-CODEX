import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('multi-login Cognito infrastructure contract', () => {
  const auth = fs.readFileSync('infra/aws/app/auth.tf', 'utf8')
  const main = fs.readFileSync('infra/aws/app/main.tf', 'utf8')
  const preSignUpLink = fs.readFileSync('infra/aws/app/lambda/cognito-pre-sign-up-link.mjs', 'utf8')
  const variables = fs.readFileSync('infra/aws/app/aws-native-variables.tf', 'utf8')

  it('Round 15: phone/SMS sign-in is retired; custom auth is back (January 2027) only for Sign in with Apple, on the mobile client', () => {
    const webClient = auth.slice(auth.indexOf('resource "aws_cognito_user_pool_client" "web"'), auth.indexOf('resource "aws_cognito_user_pool_client" "mobile"'))
    const mobileClient = auth.slice(auth.indexOf('resource "aws_cognito_user_pool_client" "mobile"'))
    expect(webClient).toMatch(/explicit_auth_flows/)
    expect(webClient).not.toMatch(/"ALLOW_CUSTOM_AUTH"/)
    expect(auth.match(/"ALLOW_CUSTOM_AUTH"/g)).toHaveLength(1)
    expect(mobileClient.slice(0, mobileClient.indexOf('\n}\n'))).toMatch(/"ALLOW_CUSTOM_AUTH"/)
    // The three triggers name only the Apple Lambda (apple-sign-in.tf), never the retired SMS ones.
    expect(auth.match(/(define_auth_challenge|create_auth_challenge|verify_auth_challenge_response)\s*=\s*\S+/g)).toEqual([
      'define_auth_challenge          = aws_lambda_function.cognito_apple_custom_auth.arn',
      'create_auth_challenge          = aws_lambda_function.cognito_apple_custom_auth.arn',
      'verify_auth_challenge_response = aws_lambda_function.cognito_apple_custom_auth.arn',
    ])
    expect(auth).not.toMatch(/cognito_(define|create|verify)_auth_challenge|sns:Publish/)
    for (const lambda of ['define', 'create', 'verify']) {
      expect(fs.existsSync(`infra/aws/app/lambda/cognito-${lambda}-auth-challenge.mjs`)).toBe(false)
    }
    expect(auth).toMatch(/pre_sign_up\s*=\s*aws_lambda_function\.cognito_pre_sign_up_link\.arn/)
    expect(auth).toMatch(/cognito-idp\.amazonaws\.com/)
  })

  it('links verified Google identities to an existing local Cognito user before first federation sign-in', () => {
    expect(preSignUpLink).toMatch(/PreSignUp_ExternalProvider/)
    expect(preSignUpLink).toMatch(/AdminLinkProviderForUserCommand/)
    expect(preSignUpLink).toMatch(/ProviderName:\s*'Google'/)
    expect(preSignUpLink).toMatch(/ProviderAttributeName:\s*'Cognito_Subject'/)
    expect(preSignUpLink).toMatch(/email_verified/)
    expect(auth).toMatch(/cognito-idp:AdminLinkProviderForUser/)
    expect(auth).toMatch(/cognito-idp:ListUsers/)
  })

  it('keeps Google federation enabled as the deployed desired state', () => {
    expect(variables).toMatch(/variable "enable_google_identity_provider"[\s\S]*?default\s*=\s*true/)
  })

  it('configures optional Google federation using the existing secret and OAuth code flow', () => {
    expect(auth).toMatch(/aws_cognito_identity_provider" "google"/)
    expect(auth).toMatch(/aws_secretsmanager_secret_version" "google_oauth"/)
    expect(auth).toMatch(/authorize_scopes\s*=\s*"openid email profile"/)
    expect(auth).toMatch(/attributes_url\s*=\s*"https:\/\/people\.googleapis\.com\/v1\/people\/me\?personFields="/)
    expect(auth).toMatch(/attributes_url_add_attributes\s*=\s*"true"/)
    expect(auth).toMatch(/authorize_url\s*=\s*"https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth"/)
    expect(auth).toMatch(/oidc_issuer\s*=\s*"https:\/\/accounts\.google\.com"/)
    expect(auth).toMatch(/token_request_method\s*=\s*"POST"/)
    expect(auth).toMatch(/token_url\s*=\s*"https:\/\/www\.googleapis\.com\/oauth2\/v4\/token"/)
    expect(auth).toMatch(/username\s*=\s*"sub"/)
    expect(auth).toMatch(/email_verified\s*=\s*"email_verified"/)
    expect(auth).toMatch(/allowed_oauth_flows\s*=\s*\["code"\]/)
    expect(auth).toMatch(/allowed_oauth_scopes\s*=\s*\[[\s\S]*?"aws\.cognito\.signin\.user\.admin"/)
    expect(auth).toMatch(/callback_urls/)
    expect(auth).toMatch(/supported_identity_providers/)
  })

  it('passes Cognito domain and Google availability to the web task and permits phone administration', () => {
    expect(main).toMatch(/AWS_COGNITO_DOMAIN/)
    expect(main).toMatch(/AWS_COGNITO_GOOGLE_ENABLED/)
    expect(auth).toMatch(/cognito-idp:ListUsers/)
    expect(auth).toMatch(/cognito-idp:AdminCreateUser/)
    expect(auth).toMatch(/cognito-idp:AdminSetUserPassword/)
    expect(auth).toMatch(/cognito-idp:AdminUpdateUserAttributes/)
  })
})
