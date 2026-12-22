# Hosted platform checks

Use a dedicated test site and register Sequester there before running these checks.

1. In Sequester setup, create the schema and verify it with a first demo import. Confirm in native Assets that the app can read the Device objects and update Recall status.
2. Connect **FDA device recalls** in Connected apps. Check the ingestion count, then search for three titles in Rovo.
3. Trigger the first openFDA poll. Check that more than one page is read, then check the hourly run in Forge logs.
4. Submit a test JSM request. As the customer, open the request detail panel and look up a seeded asset tag.
5. Use the distribution link to repeat setup and the campaign workflow on a second clean site.
