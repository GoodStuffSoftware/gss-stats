// The access-control layer in front of a provider (lifted from the platform pilot's allowlist wrapper): an identity
// signs in only when the legacy `roleFor` still gives its email a role (owner allowlist, or a viewer key in KV).
// Anyone else is refused as `unknown-user`. The server handler does not create users (an unlinked subject is
// `unknown-user` there), so this wrapper finds the user by subject, then by email, and creates and links one on first use.
import { Refusal } from '@platform/signin-server'
import type { SignInProvider, UserDirectory } from '@platform/signin-server'
import { roleFor } from '../../auth'
import type { AuthConfig, Role, ViewerStore } from '../../auth'

export interface AllowRoleOptions {
  config: AuthConfig
  viewers?: ViewerStore | undefined
  /** `devBypassEmail(env, url)`: non-null only with AUTH_DEV_BYPASS=1 on a loopback host. That email counts as an owner. */
  devBypass?: string | null | undefined
  users: UserDirectory
}

export function allowRole(inner: SignInProvider, options: AllowRoleOptions): SignInProvider {
  const { config, viewers, users } = options
  const devBypass = options.devBypass ?? null

  async function role(email: string): Promise<Role | null> {
    if (devBypass !== null && email === devBypass) return 'owner'
    return roleFor(email, config, viewers)
  }

  return {
    ...inner,
    async finish(input, ctx) {
      const identity = await inner.finish(input, ctx)
      const attempted = `${identity.provider}:${identity.subject}`
      const email = identity.email?.toLowerCase()
      if (email === undefined || !identity.emailVerified || (await role(email)) === null) {
        throw new Refusal('unknown-user', 'address has no stats role', attempted)
      }
      if ((await users.findBySubject(identity.provider, identity.subject)) === null) {
        const existing = await users.findByEmail(email)
        const userId = existing?.id ?? (await users.create({ email, emailVerified: true }).then((r) => (r.status === 'created' ? r.user.id : null)))
        if (userId == null) throw new Refusal('unknown-user', 'no local user')
        const linked = await users.linkSubject(identity.provider, identity.subject, userId)
        if (linked === 'conflict' || linked === 'no-user') throw new Refusal('unknown-user', 'subject cannot be linked')
      }
      return identity
    },
  }
}
