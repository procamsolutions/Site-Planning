# Commercial release: a separate phase

None of this is built. It's the work between a working Windows port and a product people pay for.
Start it only after the [pending Windows checks](../README.md#pending-windows-checks) pass.

## Decisions to make first

| Decision | Suggested starting point |
|---|---|
| Who collects payment and sales tax | A merchant of record, so tax and invoices aren't your job |
| Plan shape | One subscription covering Mac and Windows |
| Devices per licence | Two, so an office PC and a laptop both work |
| Offline allowance | 30 days between successful licence checks |
| After cancellation or expiry | Open, view and export still work; editing stops |
| Distribution of the Mac app | Website or App Store. This changes what billing is allowed |

## Work

1. **Billing on your website.** Checkout, receipts, plan changes, cancellation and refunds. The app
   links to the website and never handles card details.
2. **Shared entitlements.** One small service holding who has paid, until when, and on how many
   devices, used by both Mac and Windows. Payment events update it; the apps only read it.
3. **Activation.** Sign in once. The service returns a signed licence that the app can verify with a
   built-in public key, so it works offline. Store it with the operating system's protected storage.
4. **Offline, cancellation and expiry.** Check quietly when online. Warn well before the offline
   allowance ends. Never delete or lock anyone's project files, and never block exporting them.
5. **Partner referrals.** A referral code or link recorded at checkout, a stated attribution window,
   renewals counted or not, refunds reversing commission, and a report each partner can check.
6. **Signed installer and updates.** A Windows code-signing certificate or cloud signing service
   (check eligibility and lead time early), then automatic updates that verify the signature before
   installing. Keep signing secrets in the build service, never in the repository.
7. **Satellite imagery.** Replace user-supplied keys, either with your own service that requests tiles
   for signed-in customers or with a provider agreement that permits a shipped key. Budget tile costs
   per customer, set usage limits, and pass the provider's terms and attribution through to users.
8. **Policies and support.** Terms, privacy policy, how to export and delete account data, and a way to
   reach support.

## What the service must never receive

Project files, floor plans, photos, site addresses or device logins. Licensing needs an account email,
a device identifier and payment status, and nothing from a project.

## Changes to the Apple app

Shared entitlements require changes there: sign-in, a licence check and the same expiry behaviour.
Propose and review them as their own change. They aren't part of the Windows work. If the Mac or iPad
app is sold through Apple's stores, check Apple's current purchase rules before designing checkout.
