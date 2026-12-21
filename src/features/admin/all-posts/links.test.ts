import { describe, expect, it } from 'vitest'
import { ALL_POSTS_MAX_LINKS, linksInPost } from './links'

describe('Admin › All posts: links in a post', () => {
  it('lists http, https and www. links with their site, without trailing punctuation, once each', () => {
    expect(linksInPost('Apply at https://placeholder.example/jobs?id=7. Or (www.Placeholder-Ship.in), or http://placeholder.example/a! https://placeholder.example/jobs?id=7')).toEqual([
      { href: 'https://placeholder.example/jobs?id=7', host: 'placeholder.example', text: 'https://placeholder.example/jobs?id=7' },
      { href: 'https://www.Placeholder-Ship.in', host: 'placeholder-ship.in', text: 'www.Placeholder-Ship.in' },
      { href: 'http://placeholder.example/a', host: 'placeholder.example', text: 'http://placeholder.example/a' },
    ])
  })

  it('leaves out emails, bare domains, other schemes and text with no links', () => {
    expect(linksInPost('Write to crew@placeholder.com, see placeholder-ship.in, or javascript:alert(1) and ftp://placeholder.example')).toEqual([])
    expect(linksInPost('')).toEqual([])
  })

  it('stops at the limit', () => {
    const body = Array.from({ length: 15 }, (_, index) => `https://placeholder.example/${index}`).join(' ')
    expect(linksInPost(body)).toHaveLength(ALL_POSTS_MAX_LINKS)
  })
})
