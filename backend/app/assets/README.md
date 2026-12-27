# ip-country.mmdb.gz

DB-IP Lite "IP to Country", December 2026, unchanged. Source: https://db-ip.com/db/download/ip-to-country-lite

Licensed under Creative Commons Attribution 4.0 (https://creativecommons.org/licenses/by/4.0/). DB-IP.com must be
credited with a link wherever a result is shown: the sign-in email and Admin > Security do this.

To refresh it, download the newest `.mmdb.gz`, check `zcat file | sha1sum` against the SHA1SUM on that page, and replace
this file. DB-IP keeps only the last two months online, which is why the file lives here and not in a build step.
