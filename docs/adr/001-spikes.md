# 001 · Forge integration gates

Status as of 22 December 2026. Sequester is registered and deployed to development. It is not installed on a site yet, so no hosted spike has run. [Hosted spike procedure](../../spikes/README.md).

| Spike      | Evidence available                                                                      | Implementation path pending site verification                                                                         |
| ---------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| S1 Assets  | Atlassian documents the Forge route and the AQL POST. Site permissions remain untested. | Use an app-owned SEQ schema. Report permission failures in setup and use the Assets role screen if required.          |
| S2 Graph   | Atlassian lists Document as indexed by Rovo Search and Chat.                            | Keep the connector in the manifest and test ingestion plus Search. Use Best Agents if end-to-end discovery fails.     |
| S3 FDA     | Public API responds from the workstation. Forge fetch is untested.                      | Backend egress is declared for api.fda.gov and the hourly job retrieves bounded pages. Keep the cache on API failure. |
| S4 Portal  | Portal request detail supports authenticated customers and a resolver.                  | Use the documented detail-panel fallback with a typed asset tag after submission.                                     |
| S5 Install | There is no installation URL or second test site.                                       | Keep install verification open and run the clean-site checklist before using a submission link.                       |

Sources

- [Assets Forge scopes and redirects](https://developer.atlassian.com/cloud/assets/assets-rest-api-guide/scopes-for-oauth-2-3LO-and-forge-apps/)
- [Rovo-indexed Graph object types](https://developer.atlassian.com/platform/teamwork-graph/object-types/#indexed-object-types-in-rovo-search-and-chat)
- [Forge authenticated portal access](https://developer.atlassian.com/platform/forge/access-to-forge-apps-for-unlicensed-users/)

The documented JSM request type creation endpoint is experimental and creates request types without a portal group. Configure the request type and add it to a portal group in Jira, then save the ID in Sequester. [JSM request type API](https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-servicedesk/#api-rest-servicedeskapi-servicedesk-servicedeskid-requesttype-post).
