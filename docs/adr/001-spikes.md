# 001 · Forge integration gates

Status as of 23 December 2026. S1, S3 and S4 passed on a live site in the development environment. [Checks](../QA.md).

| Spike      | Result                                                                                                                                               | Decision                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| S1 Assets  | Passed. The app cannot create a schema or gain a role on one by itself. A signed-in administrator can create it, then add the app to the Users role. | Setup creates the schema as the administrator and shows whether the role is granted. |
| S2 Graph   | Connector is deployed. Ingestion and Rovo Search are not tested, because an organisation administrator must connect it.                              | Keep the connector in the manifest.                                                  |
| S3 FDA     | Passed. Forge fetched and cached the current notices.                                                                                                | Hourly job with bounded pages. The cache is kept if the API fails.                   |
| S4 Portal  | Passed. The request detail panel reported a device on hold.                                                                                          | Use the detail panel with a typed asset tag.                                         |
| S5 Install | Not tested on a second site.                                                                                                                         | Check the sharing link on a clean site.                                              |

Sources

- [Assets Forge scopes and redirects](https://developer.atlassian.com/cloud/assets/assets-rest-api-guide/scopes-for-oauth-2-3LO-and-forge-apps/)
- [Rovo-indexed Graph object types](https://developer.atlassian.com/platform/teamwork-graph/object-types/#indexed-object-types-in-rovo-search-and-chat)
- [Forge authenticated portal access](https://developer.atlassian.com/platform/forge/access-to-forge-apps-for-unlicensed-users/)

The documented JSM request type creation endpoint is experimental and creates request types without a portal group. Configure the request type and add it to a portal group in Jira, then save the ID in Sequester. [JSM request type API](https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-servicedesk/#api-rest-servicedeskapi-servicedesk-servicedeskid-requesttype-post).
