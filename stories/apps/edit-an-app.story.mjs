// US-APPS-14: edit declarations on a disposable, signature-verifying loopback app.
const owner = 'z6MkqqiSjqcT9NasDUXiymyB8kpgz6h3CNQaghGAoXsaYJ2f'
const origin = `http://localhost:${process.env.PORT ?? '4790'}`

export default {
  id: 'US-APPS-14',
  title: "Change an app's name, description and config fields",
  story: 'mobile/user-workflows/apps/edit-an-app',
  async run(t) {
    const reset = await fetch(`${origin}/app-settings-fixture/reset`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'})
    if (!reset.ok) throw new Error('Could not reset the disposable app fixture')
    await t.step('Open the original app', async () => {
      await t.tap('trail-identity')
      await t.tap('me-server')
      await t.type('me-server-input', origin)
      await t.tap('me-server-connect')
      await t.back()
      await t.tap('me-import')
      await t.type('me-import-text', 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about')
      await t.type('me-import-name', 'fixture-owner')
      await t.tap('me-import-save')
      await t.tap('me-done')
      await t.tap('open-site')
      await t.type('site-url', `hm://${owner}/settings-app`)
      await t.tap('site-url-open')
      await t.expectText('doc-title', 'Weather app')
    })
    await t.step('Open Settings on an app I can write', async () => {
      await t.tap('app-settings-open')
      await t.see('app-settings-name')
    })
    await t.step('Rename the app and add required public and private fields', async () => {
      await t.type('app-settings-name', 'Forecast studio')
      await t.type('app-settings-summary', 'Forecasts for my regions')
      await t.tap('app-settings-fields')
      await t.tap('app-fields-add-public')
      await t.type('app-fields-public-1-name', 'region')
      await t.type('app-fields-public-1-description', 'Forecast region')
      await t.tap('app-fields-add-private')
      await t.type('app-fields-private-1-name', 'providerToken')
      await t.type('app-fields-private-1-description', 'Provider access token')
      await t.tap('app-fields-done')
    })
    await t.step('Sign and publish the app settings', async () => {
      await t.tap('app-settings-save')
      await t.expectText('doc-title', 'Forecast studio')
      const result = await fetch(`${origin}/app-settings-fixture/assert`, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({publishes: 1}),
      })
      if (!result.ok) throw new Error('Expected exactly one verified, signed publication')
    })
    await t.step('Check the missing fields in Hosting and the published details on Home', async () => {
      await t.see('Hosting')
      await t.expectText('app-missing-public', 'Missing public fields: city, region')
      await t.expectText('app-missing-private', 'Missing private fields: token, providerToken')
      await t.tap('app-settings-home')
      await t.expectText('app-home-summary', 'Forecasts for my regions')
      const address = await t.session.find('trail-address')
      const label = address.props['aria-label'] ?? address.props.label
      t.check(label?.startsWith('Address: Forecast studio, Signed · '), `Unexpected address label: ${label}`)
      await t.expectText('app-missing-public', 'Missing public fields: city, region')
      await t.expectText('app-missing-private', 'Missing private fields: token, providerToken')
    })
  },
}
