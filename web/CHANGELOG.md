# Changelog

## [0.21.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.20.0...web-v0.21.0) (2027-01-02)


### Features

* **explore:** add location.explore_filter so AI search can skip postings outside the location policy ([#8533](https://github.com/career-ops-hq/career-ops/issues/8533)) ([2ae6c3c](https://github.com/career-ops-hq/career-ops/commit/2ae6c3c0bc3e500b1808ad378cb7f6816325dab6))
* **modes:** add Swedish market mode set (modes/sv) ([#8299](https://github.com/career-ops-hq/career-ops/issues/8299)) ([6d4ee1e](https://github.com/career-ops-hq/career-ops/commit/6d4ee1ebcdeedb8ac123622e8d8850b8927fd877))
* **modes:** score only the pay a posting states ([#10172](https://github.com/career-ops-hq/career-ops/issues/10172)) ([83d3797](https://github.com/career-ops-hq/career-ops/commit/83d37972464b4ff3f6a045a1e6b172c0a6f389d3))
* **pdf:** verify each rendered PDF before it is indexed ([#1926](https://github.com/career-ops-hq/career-ops/issues/1926)) ([#9038](https://github.com/career-ops-hq/career-ops/issues/9038)) ([c264725](https://github.com/career-ops-hq/career-ops/commit/c26472510969b0ce0fc38140bedc015802ac460b))
* **shift:** fill the shift fields of reports and show them in the tracker index and the web app ([#10163](https://github.com/career-ops-hq/career-ops/issues/10163)) ([82435a4](https://github.com/career-ops-hq/career-ops/commit/82435a44031ffaa49d5a156a04b496f068081990))
* **tracker:** add Timeout and Offline terminal states at funnel rank 1 ([#9470](https://github.com/career-ops-hq/career-ops/issues/9470)) ([#10072](https://github.com/career-ops-hq/career-ops/issues/10072)) ([e7ef794](https://github.com/career-ops-hq/career-ops/commit/e7ef7945cd51d3e65e47f5e0ce2dad81c0ca19a9))
* **web:** add /api/clis/auth status and trigger route ([#8438](https://github.com/career-ops-hq/career-ops/issues/8438)) ([c7743f2](https://github.com/career-ops-hq/career-ops/commit/c7743f2eacd30af64d93367dcc1aaa76ae7a8a99))
* **web:** answer CV Match gaps with notes for intake ([#10316](https://github.com/career-ops-hq/career-ops/issues/10316)) ([bdc061a](https://github.com/career-ops-hq/career-ops/commit/bdc061a8ce29a1e40545b97ff207ecd87350f418))
* **web:** archive tracker rows out of the pipeline ALL tab ([#8291](https://github.com/career-ops-hq/career-ops/issues/8291)) ([6bc7da3](https://github.com/career-ops-hq/career-ops/commit/6bc7da313146406437b8d99baa922cad3b43f9d4))
* **web:** mark a role re-listed under a new URL as Reposted ([#10759](https://github.com/career-ops-hq/career-ops/issues/10759)) ([2d28a71](https://github.com/career-ops-hq/career-ops/commit/2d28a719b2ed059621ce6b89a5f66d99b96a7c93))
* **web:** pass --add-dir for the code root from the assistant, apply planner, cv ingest and explore workers ([#8468](https://github.com/career-ops-hq/career-ops/issues/8468)) ([14dec1b](https://github.com/career-ops-hq/career-ops/commit/14dec1b9c6909449f481b46f75d661b1ac9136ec))
* **web:** put the Pipeline inbox filters above the list ([#9869](https://github.com/career-ops-hq/career-ops/issues/9869)) ([8f85975](https://github.com/career-ops-hq/career-ops/commit/8f85975be6e8d3e85ba5eaa7d6d68b774a9f610f))
* **web:** re-score an evaluated role from its report page ([#10134](https://github.com/career-ops-hq/career-ops/issues/10134)) ([535fdb3](https://github.com/career-ops-hq/career-ops/commit/535fdb3dcfe9c9c14fe7a18a973b440581023647))
* **web:** run the reverse-ATS sweep as a scheduled job with vendor, liveness and digest options ([#8563](https://github.com/career-ops-hq/career-ops/issues/8563)) ([57ed518](https://github.com/career-ops-hq/career-ops/commit/57ed5181220f3296b5c6afd040901efe1c072ae2))
* **web:** score a single shortlist item ([#10133](https://github.com/career-ops-hq/career-ops/issues/10133)) ([514159b](https://github.com/career-ops-hq/career-ops/commit/514159b6e4f452613ec55f7d33b27c7a99e4b192)), refs [#10128](https://github.com/career-ops-hq/career-ops/issues/10128)
* **web:** show an uncertain liveness check and a stale badge on Today cards ([#8846](https://github.com/career-ops-hq/career-ops/issues/8846)) ([1e92297](https://github.com/career-ops-hq/career-ops/commit/1e92297ebab9223fbefd1b88b5eee95148aa58f0))
* **web:** show pipeline health and why a posting has no score ([#8144](https://github.com/career-ops-hq/career-ops/issues/8144)) ([fa79c1f](https://github.com/career-ops-hq/career-ops/commit/fa79c1ff78fba9eb25626a1b560414fed3057885))
* **web:** show posted pay in the web app ([#9436](https://github.com/career-ops-hq/career-ops/issues/9436)) ([da92158](https://github.com/career-ops-hq/career-ops/commit/da9215866fc7bf2ecd054a60c91d8c1c56c6f09d))
* **web:** show posted pay on Pipeline inbox rows ([#10132](https://github.com/career-ops-hq/career-ops/issues/10132)) ([057f4b7](https://github.com/career-ops-hq/career-ops/commit/057f4b7254fbb5ee79c699c11b8bece96254dde4)), refs [#10127](https://github.com/career-ops-hq/career-ops/issues/10127)
* **web:** show the score key above the Awaiting your decision list ([#10075](https://github.com/career-ops-hq/career-ops/issues/10075)) ([45c6799](https://github.com/career-ops-hq/career-ops/commit/45c6799345dd770c236f2b5f11de28b36995315a))
* **web:** stack the Pipeline row on a phone ([#10076](https://github.com/career-ops-hq/career-ops/issues/10076)) ([2b4c042](https://github.com/career-ops-hq/career-ops/commit/2b4c042f69d521cd5685712c323f49fb13dd2a1f))


### Bug Fixes

* **agent-inbox:** keep an item whose text holds an invisible line break ([#10478](https://github.com/career-ops-hq/career-ops/issues/10478)) ([29b6ffb](https://github.com/career-ops-hq/career-ops/commit/29b6ffbf918360213db29726dba363595adda75b))
* **apply:** never submit, also when the user reviewed the form and asks for it ([#11065](https://github.com/career-ops-hq/career-ops/issues/11065)) ([a87b727](https://github.com/career-ops-hq/career-ops/commit/a87b727ee04713a66974fd244c30603898e7273f))
* **capture:** save pasted JD text for a queued row that has none ([#9799](https://github.com/career-ops-hq/career-ops/issues/9799)) ([d279f88](https://github.com/career-ops-hq/career-ops/commit/d279f8864b5716e7401b48880b3ef042411a4231))
* **cv-studio:** warn when a rewrite drops a metric from the bullet ([#9940](https://github.com/career-ops-hq/career-ops/issues/9940)) ([e58a913](https://github.com/career-ops-hq/career-ops/commit/e58a9132c3d1826458d1c906ac4c52c8a4b492c9))
* **i18n:** correct Norwegian strings that say the wrong thing ([#10731](https://github.com/career-ops-hq/career-ops/issues/10731)) ([7c21d96](https://github.com/career-ops-hq/career-ops/commit/7c21d9645ee1963c6ca70176d487922c3fae119f))
* **inbox:** save a skip to the pipeline that its link opens ([#10601](https://github.com/career-ops-hq/career-ops/issues/10601)) ([c95efa0](https://github.com/career-ops-hq/career-ops/commit/c95efa0979792a25b78b1a1946a3eeeb3019c4d4))
* **locks:** a reused inode number no longer frees a live lock ([#10195](https://github.com/career-ops-hq/career-ops/issues/10195)) ([2307e5e](https://github.com/career-ops-hq/career-ops/commit/2307e5e9141c491cc901a02c9b04b1c44d4f8681))
* **locks:** fail at once in a folder that cannot be written ([#10065](https://github.com/career-ops-hq/career-ops/issues/10065)) ([3062438](https://github.com/career-ops-hq/career-ops/commit/30624380190d9660407383d8fecd2cb8cc252420))
* **machine-summary-section:** do not read inline code as a fence opener ([#8180](https://github.com/career-ops-hq/career-ops/issues/8180)) ([1450881](https://github.com/career-ops-hq/career-ops/commit/1450881aa62e74f7a6266b366c52750523229907))
* **pipeline:** open, queue and match an inbox link without its stored backslashes ([#10198](https://github.com/career-ops-hq/career-ops/issues/10198)) ([37298af](https://github.com/career-ops-hq/career-ops/commit/37298af908c164fb2442d0bcf725c5781f526ad0))
* reject application kit output after failed CLI exits ([#10356](https://github.com/career-ops-hq/career-ops/issues/10356)) ([f2aea28](https://github.com/career-ops-hq/career-ops/commit/f2aea28f8d506bee365e610359aedff65650460c)), refs [#10320](https://github.com/career-ops-hq/career-ops/issues/10320)
* **scan:** clean portal filter words consistently with Explore ([#10755](https://github.com/career-ops-hq/career-ops/issues/10755)) ([d97a048](https://github.com/career-ops-hq/career-ops/commit/d97a048953f7591e022477d5cf3be9688381767d))
* **tracker:** add multilingual Timeout and Offline aliases ([#9470](https://github.com/career-ops-hq/career-ops/issues/9470)) ([#10027](https://github.com/career-ops-hq/career-ops/issues/10027)) ([f8eb11b](https://github.com/career-ops-hq/career-ops/commit/f8eb11bfa3b205962f48b576609a016e74761115))
* **tracker:** follow a tracker link through a linked folder on disk ([#10301](https://github.com/career-ops-hq/career-ops/issues/10301)) ([b86323c](https://github.com/career-ops-hq/career-ops/commit/b86323c622e780a4cf6966a695d07b66df8d323f))
* **upload-name:** keep C++ and C# apart from C in the CV file name ([#10271](https://github.com/career-ops-hq/career-ops/issues/10271)) ([191c7a3](https://github.com/career-ops-hq/career-ops/commit/191c7a387b48048811de80fe260765be1d55fb1c))
* **url-key:** drop the language from a hash-route posting key ([#9850](https://github.com/career-ops-hq/career-ops/issues/9850)) ([e511250](https://github.com/career-ops-hq/career-ops/commit/e5112504ec55a172046c53f24c3ecde2b3fa9c07))
* **url-key:** treat Breezy, Rippling and Pinpoint apply links as application forms ([#10710](https://github.com/career-ops-hq/career-ops/issues/10710)) ([ea17d96](https://github.com/career-ops-hq/career-ops/commit/ea17d96622aa7561d8922abf626e6f477fcae549))
* **web/i18n:** keep Remote in the Norwegian location hint ([#10175](https://github.com/career-ops-hq/career-ops/issues/10175)) ([3cb2a8e](https://github.com/career-ops-hq/career-ops/commit/3cb2a8e729a05f7554a68e3070f923d7100e66f2))
* **web/tests:** page loads in browser suites wait for React's swap ([#10030](https://github.com/career-ops-hq/career-ops/issues/10030)) ([e0a1693](https://github.com/career-ops-hq/career-ops/commit/e0a1693feef04a2c0008950f905747ab1427b883))
* **web:** a form cannot submit itself while Fill works on it ([#9956](https://github.com/career-ops-hq/career-ops/issues/9956)) ([e403ebe](https://github.com/career-ops-hq/career-ops/commit/e403ebebb258fea1e018b624bb2bb0a32e2fb48a))
* **web:** allow a same-origin request on the scheme's default port ([#10661](https://github.com/career-ops-hq/career-ops/issues/10661)) ([8c6af88](https://github.com/career-ops-hq/career-ops/commit/8c6af8888937c221b884c66c9c7ac240ef881252))
* **web:** an AI fill says when the page moved on by itself ([#10625](https://github.com/career-ops-hq/career-ops/issues/10625)) ([ae5ee9e](https://github.com/career-ops-hq/career-ops/commit/ae5ee9e255396e39609dea507a24821a071a92f9))
* **web:** an interrupted template copy or rename can be done again ([#9999](https://github.com/career-ops-hq/career-ops/issues/9999)) ([4147843](https://github.com/career-ops-hq/career-ops/commit/414784398a63709ad54af78c9ded2c8aeb02d4af))
* **web:** back cv.md up once per editing session, not after every pause ([#9771](https://github.com/career-ops-hq/career-ops/issues/9771)) ([528eee3](https://github.com/career-ops-hq/career-ops/commit/528eee3e08f0a0171463e0c5fc0eb8be848208ff)), refs [#9759](https://github.com/career-ops-hq/career-ops/issues/9759)
* **web:** cancel ordinary discovery scanner children ([#10358](https://github.com/career-ops-hq/career-ops/issues/10358)) ([4df2ae5](https://github.com/career-ops-hq/career-ops/commit/4df2ae563be2e32157449b191a46b4a30408573c))
* **web:** distinguish stopped scheduled scans from completion ([#10362](https://github.com/career-ops-hq/career-ops/issues/10362)) ([5b4fb56](https://github.com/career-ops-hq/career-ops/commit/5b4fb56356a6b7a9977864216f123eb0ed44de5a))
* **web:** do not strip a non-numeric port from an unbracketed Host ([#10660](https://github.com/career-ops-hq/career-ops/issues/10660)) ([bc7b036](https://github.com/career-ops-hq/career-ops/commit/bc7b036820413ed328dfce1dd9bfc92fc273b316))
* **web:** don't delete saved answers past the panel's limits ([#10278](https://github.com/career-ops-hq/career-ops/issues/10278)) ([64df4b8](https://github.com/career-ops-hq/career-ops/commit/64df4b84e3834ba496ced473fb9e67ef28191ee6))
* **web:** end an AI run when the CLI exits, not when its helpers do ([#9986](https://github.com/career-ops-hq/career-ops/issues/9986)) ([3c5ed0f](https://github.com/career-ops-hq/career-ops/commit/3c5ed0fb8dd67b92fb6019a78700229975def99a))
* **web:** end every scheduled run, and stop one job from blocking the rest ([#9802](https://github.com/career-ops-hq/career-ops/issues/9802)) ([ca1d634](https://github.com/career-ops-hq/career-ops/commit/ca1d63417e119b1dc9cc8cca458467a22d741ab7))
* **web:** evaluating again finishes an interrupted save ([#9960](https://github.com/career-ops-hq/career-ops/issues/9960)) ([fd080ae](https://github.com/career-ops-hq/career-ops/commit/fd080aefc87afc1de155ed0ea70bc6a47076596b))
* **web:** fill a corrected answer when its question got a follow-up box ([#10445](https://github.com/career-ops-hq/career-ops/issues/10445)) ([971b1ed](https://github.com/career-ops-hq/career-ops/commit/971b1edfdbd47579b659ba36dda01dc471b98dce))
* **web:** Fill keeps each answer with the question it was given for ([#10015](https://github.com/career-ops-hq/career-ops/issues/10015)) ([17c4540](https://github.com/career-ops-hq/career-ops/commit/17c4540b63a8d7f1131b99b4073b160817bfe64d))
* **web:** follow a linked file when saving a remembered fact, appearance or prep progress ([#10547](https://github.com/career-ops-hq/career-ops/issues/10547)) ([4948eab](https://github.com/career-ops-hq/career-ops/commit/4948eab60b98d560ae22a5a3e8ea82f59c960236))
* **web:** follow a linked file when saving scan targets, page format or personalization ([#10049](https://github.com/career-ops-hq/career-ops/issues/10049)) ([6612524](https://github.com/career-ops-hq/career-ops/commit/6612524dd3c79a3eaabb619880757186f8259859))
* **web:** follow a linked user file when memory, follow-ups or archive saves ([#10655](https://github.com/career-ops-hq/career-ops/issues/10655)) ([948005b](https://github.com/career-ops-hq/career-ops/commit/948005b756c34e89d44c752afbd2582484dd0bde))
* **web:** hide scheduled scan controls the scan ignores ([#10109](https://github.com/career-ops-hq/career-ops/issues/10109)) ([#10112](https://github.com/career-ops-hq/career-ops/issues/10112)) ([faff362](https://github.com/career-ops-hq/career-ops/commit/faff3620fe75ce495e1541af55578200c33f3bd6))
* **web:** hide the inbox key hint on phones, label the report's decision ([#10170](https://github.com/career-ops-hq/career-ops/issues/10170)) ([35b97cf](https://github.com/career-ops-hq/career-ops/commit/35b97cf7f8e4f1db8437db977eb8a775f2496f47))
* **web:** hold back every consent checkbox with one rule ([#10563](https://github.com/career-ops-hq/career-ops/issues/10563)) ([f110530](https://github.com/career-ops-hq/career-ops/commit/f11053013280fbddab1e5a7850ec50556e781cc1))
* **web:** hold the first-score window back while another dialog is open ([#10236](https://github.com/career-ops-hq/career-ops/issues/10236)) ([e8b116a](https://github.com/career-ops-hq/career-ops/commit/e8b116a96c906ff8950ff7a5c494e423b59631a2))
* **web:** honor configured manual scan timeouts ([#10363](https://github.com/career-ops-hq/career-ops/issues/10363)) ([4071f97](https://github.com/career-ops-hq/career-ops/commit/4071f9779820003574ee3c58461a9c85eb59d5a4))
* **web:** keep a failed follow-up's error when Today reloads its list ([#10069](https://github.com/career-ops-hq/career-ops/issues/10069)) ([3db4dc5](https://github.com/career-ops-hq/career-ops/commit/3db4dc59fc50546d73dfac7d687fd4c22bc3144c))
* **web:** keep a failed save's reason inside the follow-up dialogs ([#10246](https://github.com/career-ops-hq/career-ops/issues/10246)) ([7d376ee](https://github.com/career-ops-hq/career-ops/commit/7d376eeb517696281d7bff384a8b75e007659186))
* **web:** keep a kit unsaved when its follow-up or status log could not be written ([#10526](https://github.com/career-ops-hq/career-ops/issues/10526)) ([#10549](https://github.com/career-ops-hq/career-ops/issues/10549)) ([5d664b4](https://github.com/career-ops-hq/career-ops/commit/5d664b48db0f50c2f45172fe86a34dda436eb4b0))
* **web:** keep a remembered fact whole when it quotes a notes marker ([#10254](https://github.com/career-ops-hq/career-ops/issues/10254)) ([0814b16](https://github.com/career-ops-hq/career-ops/commit/0814b161ebe8e59b05b77610f857f8a6e9d528e8))
* **web:** keep backups whole and as private as the file ([#10038](https://github.com/career-ops-hq/career-ops/issues/10038)) ([237ef47](https://github.com/career-ops-hq/career-ops/commit/237ef47450d80484b2516fc4ff8e977f303a4372))
* **web:** keep no copy of application answers in the temp folder ([#10351](https://github.com/career-ops-hq/career-ops/issues/10351)) ([89e89a3](https://github.com/career-ops-hq/career-ops/commit/89e89a367cdac1cb53f6b222be860d3fa61a3de2))
* **web:** keep saved scan targets when the profile card is confirmed ([#10542](https://github.com/career-ops-hq/career-ops/issues/10542)) ([7439305](https://github.com/career-ops-hq/career-ops/commit/7439305f6253a674731288c07fd0b9fe4766c7d5))
* **web:** keep the list's shortcut keys out of the assistant panel ([#10624](https://github.com/career-ops-hq/career-ops/issues/10624)) ([022624f](https://github.com/career-ops-hq/career-ops/commit/022624fd39cb4013107ae4b7c9133346d758a153))
* **web:** keep unsaved answers and template edits when the page is left ([#10492](https://github.com/career-ops-hq/career-ops/issues/10492)) ([3037d3a](https://github.com/career-ops-hq/career-ops/commit/3037d3a88ac57050fb58bd816a1db89626f79e27))
* **web:** let /api/prep-progress save any state it loads, and say so when it can't ([#9241](https://github.com/career-ops-hq/career-ops/issues/9241)) ([2fbc68c](https://github.com/career-ops-hq/career-ops/commit/2fbc68c21bc2c476cd11b670688658c0f8c09e77))
* **web:** let only the top dialog trap focus and handle Escape ([#9728](https://github.com/career-ops-hq/career-ops/issues/9728)) ([f8fc90e](https://github.com/career-ops-hq/career-ops/commit/f8fc90e8c26b00ce034c822de3ccc5b04db4f2b5)), refs [#9716](https://github.com/career-ops-hq/career-ops/issues/9716)
* **web:** list saved application kits next to macOS ._ companion files ([#10489](https://github.com/career-ops-hq/career-ops/issues/10489)) ([3e8e35d](https://github.com/career-ops-hq/career-ops/commit/3e8e35d684daf83b7c52e66d24ea00529e8c76e2))
* **web:** match non-English work-authorization, nationality and salary questions ([#10648](https://github.com/career-ops-hq/career-ops/issues/10648)) ([93a2f8f](https://github.com/career-ops-hq/career-ops/commit/93a2f8f1e0af07e982e91773f06bf45d6ace77f1))
* **web:** never keep a company logo cut off by a full disk ([#10244](https://github.com/career-ops-hq/career-ops/issues/10244)) ([338d87f](https://github.com/career-ops-hq/career-ops/commit/338d87f7791f7ab074839ab70c68584fab362ff4))
* **web:** open the CV of the report on the page, not the row number's ([#10266](https://github.com/career-ops-hq/career-ops/issues/10266)) ([daf643d](https://github.com/career-ops-hq/career-ops/commit/daf643d9fc3cf9bd263877ee5ad1fcb2b995cd46))
* **web:** pass the scanner's matched title keyword to Explore's label ([#10712](https://github.com/career-ops-hq/career-ops/issues/10712)) ([19bc1f2](https://github.com/career-ops-hq/career-ops/commit/19bc1f2d109a57d3143cb9a6b0dfb1ddcf410df1))
* **web:** persist deliberate final-question removal ([#10365](https://github.com/career-ops-hq/career-ops/issues/10365)) ([8cdda34](https://github.com/career-ops-hq/career-ops/commit/8cdda3421da9bda441a8f65b0c915961b8e8107b))
* **web:** read a score typed in fullwidth digits ([#10088](https://github.com/career-ops-hq/career-ops/issues/10088)) ([ccddfd7](https://github.com/career-ops-hq/career-ops/commit/ccddfd72260925f6e9e3837f7a85787eaa57e21a))
* **web:** read blocked, expired and noted pipeline rows in the inbox ([#10718](https://github.com/career-ops-hq/career-ops/issues/10718)) ([cc70609](https://github.com/career-ops-hq/career-ops/commit/cc706098b46227ced83b804ba22a60b86c57d551))
* **web:** recognize jnr as junior seniority ([#10155](https://github.com/career-ops-hq/career-ops/issues/10155)) ([#10240](https://github.com/career-ops-hq/career-ops/issues/10240)) ([cd65d3b](https://github.com/career-ops-hq/career-ops/commit/cd65d3b9c36746bfd638fb488417cbd08731545a))
* **web:** report a saved job as added when only the scan history fails ([#10005](https://github.com/career-ops-hq/career-ops/issues/10005)) ([d30b94c](https://github.com/career-ops-hq/career-ops/commit/d30b94c5b4158b742e320b903f56395fe1a0fb01))
* **web:** report incomplete assistant responses ([#10357](https://github.com/career-ops-hq/career-ops/issues/10357)) ([aa8c927](https://github.com/career-ops-hq/career-ops/commit/aa8c92733c5518a3d7eba31cd6097166c9f7e229))
* **web:** save a fact that is only part of an existing note ([#9984](https://github.com/career-ops-hq/career-ops/issues/9984)) ([4a32c20](https://github.com/career-ops-hq/career-ops/commit/4a32c20406fdabc016943ecbe78acfa624b51694))
* **web:** save a logged follow-up whole or not at all ([#10012](https://github.com/career-ops-hq/career-ops/issues/10012)) ([50b17e3](https://github.com/career-ops-hq/career-ops/commit/50b17e390e0d4803f797212ede51dbbd3c283a17))
* **web:** save every job title when scan targets are updated ([#9930](https://github.com/career-ops-hq/career-ops/issues/9930)) ([52fdd68](https://github.com/career-ops-hq/career-ops/commit/52fdd68c47c4e8eedddbf13dd1860a396e934103))
* **web:** saving an application kit again finishes an interrupted save ([#9935](https://github.com/career-ops-hq/career-ops/issues/9935)) ([0bad554](https://github.com/career-ops-hq/career-ops/commit/0bad554d0a0a76e2fb8c2cdc176e018be3704b11))
* **web:** say so when a status key is pressed while another status is being saved ([#10055](https://github.com/career-ops-hq/career-ops/issues/10055)) ([9b78326](https://github.com/career-ops-hq/career-ops/commit/9b78326567ab651f9229a61b7393c4515005d704))
* **web:** say when a remembered fact was not saved ([#9943](https://github.com/career-ops-hq/career-ops/issues/9943)) ([59e9735](https://github.com/career-ops-hq/career-ops/commit/59e973518490ed5b7cf7bb51f33615849120e17f))
* **web:** say which LinkedIn paste actually imports ([#8947](https://github.com/career-ops-hq/career-ops/issues/8947)) ([b371aa1](https://github.com/career-ops-hq/career-ops/commit/b371aa1b4e65d79a7952a9a00d6fd06b21ab50fe))
* **web:** show an inbox request that contains "→ result:" whole ([#10284](https://github.com/career-ops-hq/career-ops/issues/10284)) ([d866b19](https://github.com/career-ops-hq/career-ops/commit/d866b1986b2779f11c08d4017a2784e0650a3a6a))
* **web:** show the whole reason when a follow-up could not be logged ([#10044](https://github.com/career-ops-hq/career-ops/issues/10044)) ([1072dad](https://github.com/career-ops-hq/career-ops/commit/1072dad2c1af0a7f6503525c1e2d4e6e4020aa0a))
* **web:** stop a second tab from replacing saved application answers ([#9904](https://github.com/career-ops-hq/career-ops/issues/9904)) ([79ddf89](https://github.com/career-ops-hq/career-ops/commit/79ddf8947d1e8dc3837230cb42e609f65b3fa4cc))
* **web:** stop dropping report header fields written in the user's language ([#3679](https://github.com/career-ops-hq/career-ops/issues/3679)) ([24d4227](https://github.com/career-ops-hq/career-ops/commit/24d422747a14c7c01fb27a089ce376893cbb4e4a))
* **web:** stop Fill waiting 8 s for a resume box that is gone ([#10388](https://github.com/career-ops-hq/career-ops/issues/10388)) ([075d3d5](https://github.com/career-ops-hq/career-ops/commit/075d3d5e70080449017f610bcae58f838eee4b55))
* **web:** tell follow-ups that share an application number apart ([#10234](https://github.com/career-ops-hq/career-ops/issues/10234)) ([40cccc9](https://github.com/career-ops-hq/career-ops/commit/40cccc91df35b767bbaa966b0bbe6f8dadf5dd95))
* **web:** tell two scored jobs with one number apart on Today ([#10294](https://github.com/career-ops-hq/career-ops/issues/10294)) ([32e74fb](https://github.com/career-ops-hq/career-ops/commit/32e74fb64a3dc829e95bbb4faaee0921eb083745))
* **web:** wrap a long conversation title in the Delete conversation dialog ([#9809](https://github.com/career-ops-hq/career-ops/issues/9809)) ([d947984](https://github.com/career-ops-hq/career-ops/commit/d947984e48cbb9a26adb784cc5fc15f1f879eac6)), refs [#9774](https://github.com/career-ops-hq/career-ops/issues/9774)
* **web:** wrap a long query in the Search palette's no-match line ([#9770](https://github.com/career-ops-hq/career-ops/issues/9770)) ([8670fef](https://github.com/career-ops-hq/career-ops/commit/8670fef27ccf0a1be2ced72b90e52ce9431c6559)), refs [#9758](https://github.com/career-ops-hq/career-ops/issues/9758)

## [0.20.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.19.0...web-v0.20.0) (2026-12-16)


### Features

* **providers:** add 34 ATS providers ported from jobcrawl (Nordic, European and US small-business systems) ([#8900](https://github.com/career-ops-hq/career-ops/issues/8900)) ([b3e53fa](https://github.com/career-ops-hq/career-ops/commit/b3e53fad69cd9c7ed857a6d957bf8a37c76c1385))
* the career-ops Map, a shared map of who's hiring ([#9285](https://github.com/career-ops-hq/career-ops/issues/9285)) ([d2c3c48](https://github.com/career-ops-hq/career-ops/commit/d2c3c487bd500c693fea572b1d6c566bcf594a9d))
* **web:** add applications kanban tracker page and API ([#8443](https://github.com/career-ops-hq/career-ops/issues/8443)) ([65a1ad5](https://github.com/career-ops-hq/career-ops/commit/65a1ad543c78ada0687fce6f3304e8e6114396ab))
* **web:** date sorts on every Pipeline tab ([#8565](https://github.com/career-ops-hq/career-ops/issues/8565)) ([9a373b9](https://github.com/career-ops-hq/career-ops/commit/9a373b97250737b83be1c143fb9f76f8c50681cc))
* **web:** show the job description and report beside the CV Studio editor ([#8672](https://github.com/career-ops-hq/career-ops/issues/8672)) ([4220d92](https://github.com/career-ops-hq/career-ops/commit/4220d9281a2ad5efd769076aa65c3c98e3756891)), closes [#7409](https://github.com/career-ops-hq/career-ops/issues/7409)
* **web:** sort Pipeline by posted and reposted date ([#8429](https://github.com/career-ops-hq/career-ops/issues/8429)) ([ed3f658](https://github.com/career-ops-hq/career-ops/commit/ed3f6587f972996f687b955ea9d6449de05cf2fd))


### Bug Fixes

* **cv-studio:** read the studio's data-root files under one handle rule ([#9079](https://github.com/career-ops-hq/career-ops/issues/9079)) ([874cc43](https://github.com/career-ops-hq/career-ops/commit/874cc43cb056f06c133237d87b625a975e74cdb8))
* **eval:** resolve language.modes_dir once for every evaluation engine ([#8682](https://github.com/career-ops-hq/career-ops/issues/8682)) ([cf9f8da](https://github.com/career-ops-hq/career-ops/commit/cf9f8da45b3f01ef88b40b97b49e9fe536597f73))
* **inbox-skip:** rebuild pipeline.md byte for byte, keeping each line's own ending ([#8964](https://github.com/career-ops-hq/career-ops/issues/8964)) ([c0c8538](https://github.com/career-ops-hq/career-ops/commit/c0c85386c28e26734d12852dffbe2a20419841c3))
* **machine-summary:** close three gaps the shared fence reader opened ([#9205](https://github.com/career-ops-hq/career-ops/issues/9205)) ([3972f2c](https://github.com/career-ops-hq/career-ops/commit/3972f2c42c129fb0232b05d616d41448f6b3b766)), closes [#9204](https://github.com/career-ops-hq/career-ops/issues/9204)
* **onboarding:** start setup on a greeting, catch the copied example profile, offer the first scan ([#8793](https://github.com/career-ops-hq/career-ops/issues/8793)) ([2eef67e](https://github.com/career-ops-hq/career-ops/commit/2eef67ec3c4f341b8f431c071339c31f67df8a43))
* **onboarding:** write the user's _profile.md and give new trackers a URL column ([#9190](https://github.com/career-ops-hq/career-ops/issues/9190)) ([30b146a](https://github.com/career-ops-hq/career-ops/commit/30b146ad87166f661759b8b99958686df0423839))
* **output-names:** fold ø, ß, ł, đ and æ in output file slugs ([#8886](https://github.com/career-ops-hq/career-ops/issues/8886)) ([1ceab8a](https://github.com/career-ops-hq/career-ops/commit/1ceab8a477506b69a5c6fde3f7afb9dbe6539785))
* read compound number words in jd-years and keep "Needs review" evaluations when clearing workers ([#8561](https://github.com/career-ops-hq/career-ops/issues/8561)) ([bc4462b](https://github.com/career-ops-hq/career-ops/commit/bc4462b34aab6eba17f41b8368e700b067b6f13a))
* **reports:** read the Machine Summary through one extractor ([#8734](https://github.com/career-ops-hq/career-ops/issues/8734)) ([ea79d1c](https://github.com/career-ops-hq/career-ops/commit/ea79d1cb16a8983c600440aca78ec45a20aecb12))
* **text:** cut limited text on a character boundary ([#8887](https://github.com/career-ops-hq/career-ops/issues/8887)) ([c4db22a](https://github.com/career-ops-hq/career-ops/commit/c4db22a42946d42f536816dbabe6b078d7303442))
* **ui-server:** validate IPv4 and IPv6 hosts and harden help and browser launch ([#8669](https://github.com/career-ops-hq/career-ops/issues/8669)) ([e038134](https://github.com/career-ops-hq/career-ops/commit/e0381344568d916ee58e1ac37352ac4a4274cac0))
* **web:** a German user got US Letter, and the warning blamed their country code ([#8997](https://github.com/career-ops-hq/career-ops/issues/8997)) ([1d4125d](https://github.com/career-ops-hq/career-ops/commit/1d4125d62bb9414335f072472916da452eed936e))
* **web:** an empty scheduled-job filter list keeps the user's portals.yml list ([#8473](https://github.com/career-ops-hq/career-ops/issues/8473)) ([d64aef8](https://github.com/career-ops-hq/career-ops/commit/d64aef883653abaa687ace4ce4a87af873151253))
* **web:** capture failed worker streams in bug reports ([#8915](https://github.com/career-ops-hq/career-ops/issues/8915)) ([b47e74e](https://github.com/career-ops-hq/career-ops/commit/b47e74e1dce5b2823ccfefa2793c1a4b01bb60d6))
* **web:** fail follow-up writes when the code root has no seeder; name both roots in path-resolver ([#8595](https://github.com/career-ops-hq/career-ops/issues/8595)) ([ee02771](https://github.com/career-ops-hq/career-ops/commit/ee02771fee7bd42928d9803b432b1127aafee1ef))
* **web:** fall back to Apply when the application link does not navigate ([#8952](https://github.com/career-ops-hq/career-ops/issues/8952)) ([536ba12](https://github.com/career-ops-hq/career-ops/commit/536ba12e7afe7589a238e0649688000d96b608f7)), closes [#8943](https://github.com/career-ops-hq/career-ops/issues/8943)
* **web:** fence Gemini CLI workers with a per-run policy file ([#9100](https://github.com/career-ops-hq/career-ops/issues/9100)) ([1ebe372](https://github.com/career-ops-hq/career-ops/commit/1ebe372d865b5b310d97caacdd8ff691549ababf)), closes [#2507](https://github.com/career-ops-hq/career-ops/issues/2507)
* **web:** group Analytics archetypes by the user's _profile.md table ([#8642](https://github.com/career-ops-hq/career-ops/issues/8642)) ([56449e2](https://github.com/career-ops-hq/career-ops/commit/56449e2bd0c9a537de44c65f495d02b7ae4eaf52))
* **web:** harden API request handling: run-log fields, output folder lookup, body caps ([#8791](https://github.com/career-ops-hq/career-ops/issues/8791)) ([cf03afc](https://github.com/career-ops-hq/career-ops/commit/cf03afcaafc1dedd0fd0d10c2c98696971cf8f87))
* **web:** name the layered mode files in the evaluate prompt ([#8744](https://github.com/career-ops-hq/career-ops/issues/8744)) ([1731e23](https://github.com/career-ops-hq/career-ops/commit/1731e2381a15b45b6f0cac803f01ff3ced7efb4b))
* **web:** read a posting's visible text before the worker's WebFetch ([#7507](https://github.com/career-ops-hq/career-ops/issues/7507)) ([#7563](https://github.com/career-ops-hq/career-ops/issues/7563)) ([645419a](https://github.com/career-ops-hq/career-ops/commit/645419a8197f4961f185ca57ad747fda2632c108))
* **web:** read every YAML file through loadYaml ([#9142](https://github.com/career-ops-hq/career-ops/issues/9142)) ([5d08134](https://github.com/career-ops-hq/career-ops/commit/5d081348618047aeac7badfe7fe5b9d620a5833f))
* **web:** record the HTTP method in the bug reporter's [api] log line ([#8674](https://github.com/career-ops-hq/career-ops/issues/8674)) ([02c39d6](https://github.com/career-ops-hq/career-ops/commit/02c39d6de09b4314a239120e93636315ab13dde8))
* **web:** render quick-evaluate errors as visible alerts ([#8949](https://github.com/career-ops-hq/career-ops/issues/8949)) ([cefafa5](https://github.com/career-ops-hq/career-ops/commit/cefafa505b87792bf533478f9f55ffe8b5df6459))
* **web:** satisfy Claude CLI fencing in application kit ([#8925](https://github.com/career-ops-hq/career-ops/issues/8925)) ([a33e680](https://github.com/career-ops-hq/career-ops/commit/a33e680fa39be95cd17df109f5cf74e4d6384660))
* **web:** size the portal health check's timeout to portals.yml ([#8631](https://github.com/career-ops-hq/career-ops/issues/8631)) ([#8632](https://github.com/career-ops-hq/career-ops/issues/8632)) ([5a90242](https://github.com/career-ops-hq/career-ops/commit/5a90242f126a197225a3b4033a9c24ba19ea0da7))

## [0.19.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.18.0...web-v0.19.0) (2026-12-01)


### Features

* **application-details:** add Role Change Radar ([#7234](https://github.com/career-ops-hq/career-ops/issues/7234)) ([b1f14d7](https://github.com/career-ops-hq/career-ops/commit/b1f14d7c8a72a1c37657ed5ffdb52e61ba696b6f))
* **dashboard,web:** send --expect-status so a stale row selection cannot be written ([#7767](https://github.com/career-ops-hq/career-ops/issues/7767)) ([b2cfab6](https://github.com/career-ops-hq/career-ops/commit/b2cfab63830773852069de7ca1a41cf2efbb1f9f))
* **github-evidence:** write scans to output/diagnostics/ ([#7006](https://github.com/career-ops-hq/career-ops/issues/7006), part 3 of [#6667](https://github.com/career-ops-hq/career-ops/issues/6667)) ([#7055](https://github.com/career-ops-hq/career-ops/issues/7055)) ([c80210e](https://github.com/career-ops-hq/career-ops/commit/c80210ef1e478f10da176036162c972be75c866d))
* **pdf:** write a recruiter-named copy of the CV for manual uploads ([#7417](https://github.com/career-ops-hq/career-ops/issues/7417)) ([#7582](https://github.com/career-ops-hq/career-ops/issues/7582)) ([5678ba0](https://github.com/career-ops-hq/career-ops/commit/5678ba027f4cb6818209230de6949d8fd88c1841))
* **web:** add a job by pasting its description ([#7854](https://github.com/career-ops-hq/career-ops/issues/7854), part 1 of 2) ([#8037](https://github.com/career-ops-hq/career-ops/issues/8037)) ([02445db](https://github.com/career-ops-hq/career-ops/commit/02445dbbc8c08242142e310812ab2a6948aa1310))
* **web:** add a Page format control to Settings ([#7613](https://github.com/career-ops-hq/career-ops/issues/7613)) ([09e2953](https://github.com/career-ops-hq/career-ops/commit/09e2953bba426740da5d3c5e1ee9754dab1257db))
* **web:** add a pasted URL to the pipeline without evaluating it ([#7819](https://github.com/career-ops-hq/career-ops/issues/7819)) ([dddcf80](https://github.com/career-ops-hq/career-ops/commit/dddcf801fbbf56160b4aac15c0d4f6d48ed91938))
* **web:** add application workspace kit ([#7383](https://github.com/career-ops-hq/career-ops/issues/7383)) ([cea8e9b](https://github.com/career-ops-hq/career-ops/commit/cea8e9bed47beeec89f510391563853412a3ce0a))
* **web:** add Kimi Code CLI support (replaces [#7959](https://github.com/career-ops-hq/career-ops/issues/7959)) ([#8041](https://github.com/career-ops-hq/career-ops/issues/8041)) ([2531591](https://github.com/career-ops-hq/career-ops/commit/2531591dbb4027fccc8c160d050fac6dee78517f))
* **web:** answer an application's follow-up questions from the job page ([#8061](https://github.com/career-ops-hq/career-ops/issues/8061)) ([72ca343](https://github.com/career-ops-hq/career-ops/commit/72ca343edab2728a96801a2ca6d81041d5f0a80c))
* **web:** appearance settings (fonts, text size, page width, hideable sidebar) ([#6905](https://github.com/career-ops-hq/career-ops/issues/6905)) ([bb3da6a](https://github.com/career-ops-hq/career-ops/commit/bb3da6a8314548aac8dd53f65eca5e4284792373))
* **web:** pass --add-dir for the code root on a split-root install ([#8100](https://github.com/career-ops-hq/career-ops/issues/8100)) ([9b5c447](https://github.com/career-ops-hq/career-ops/commit/9b5c4474a878de9c07e681440c03b20cc1cb8ab2))
* **web:** Preparation page and prep checklist ([#6824](https://github.com/career-ops-hq/career-ops/issues/6824)) ([15aef6a](https://github.com/career-ops-hq/career-ops/commit/15aef6aaa8717600a2f0e6e3063415b59c79d5b3))
* **web:** read a PDF, DOCX, MD or TXT job description into Paste text ([#7854](https://github.com/career-ops-hq/career-ops/issues/7854), part 2 of 2) ([#8038](https://github.com/career-ops-hq/career-ops/issues/8038)) ([1e537d7](https://github.com/career-ops-hq/career-ops/commit/1e537d73397f25583c9da89d1b92f37021203a6a))
* **web:** show days found, days posted, and open or closed on each inbox listing ([#8142](https://github.com/career-ops-hq/career-ops/issues/8142)) ([f79f060](https://github.com/career-ops-hq/career-ops/commit/f79f0602f210820c9f38aaad506f246ae0c6ae56))
* **web:** show when each awaiting-decision posting was found, posted, and last checked open ([#7733](https://github.com/career-ops-hq/career-ops/issues/7733)) ([8b97a10](https://github.com/career-ops-hq/career-ops/commit/8b97a100d8de78ecc4a2f616cb9a38fb2300877d))
* **web:** skip the in-app browser on sites the user signs in to (apply.handoff_hosts) ([#7431](https://github.com/career-ops-hq/career-ops/issues/7431)) ([5ba0e2f](https://github.com/career-ops-hq/career-ops/commit/5ba0e2f7ea1b33abcee4379b6a29d248df6a5de9))


### Bug Fixes

* **analytics:** chart a negated remote as on-site, not Remote ([#7648](https://github.com/career-ops-hq/career-ops/issues/7648)) ([7cdc2d4](https://github.com/career-ops-hq/career-ops/commit/7cdc2d4cf9971b43e4618c94e3d5542d621b8844))
* **ascii-fold:** fold fullwidth letters and ligatures instead of deleting them ([#8173](https://github.com/career-ops-hq/career-ops/issues/8173)) ([45b2c02](https://github.com/career-ops-hq/career-ops/commit/45b2c0236a1da162f8a8d4f057c494221755b54a))
* **assistant:** spill an oversized chat prompt like every other CLI route ([#7381](https://github.com/career-ops-hq/career-ops/issues/7381)) ([1df25bf](https://github.com/career-ops-hq/career-ops/commit/1df25bf339e1f5aea6426fd4b9303dbd5322d75d))
* **company-history:** do not read inherited keys as verdict labels ([#7872](https://github.com/career-ops-hq/career-ops/issues/7872)) ([d8b2ea9](https://github.com/career-ops-hq/career-ops/commit/d8b2ea9c0d5623616d95305a679a16eb71e98fe1))
* **company-presentation:** use the normalized company for label and logo ([#7936](https://github.com/career-ops-hq/career-ops/issues/7936)) ([d4badf3](https://github.com/career-ops-hq/career-ops/commit/d4badf32bc861176aa9df62ea3236f4dae254ddd))
* **doctor:** start onboarding when YAML prerequisites are empty ([#7603](https://github.com/career-ops-hq/career-ops/issues/7603)) ([f03fbb7](https://github.com/career-ops-hq/career-ops/commit/f03fbb7a45bb3140de1ab8025749e65ffcb483ac))
* **eval:** preserve existing artifacts when an evaluation save collides ([#5717](https://github.com/career-ops-hq/career-ops/issues/5717)) ([4f017d9](https://github.com/career-ops-hq/career-ops/commit/4f017d9309e7743df9b2e9b67ab010defca58cd5))
* **inbox-rank:** read a comma decimal as one pay amount ([#8055](https://github.com/career-ops-hq/career-ops/issues/8055)) ([9741aab](https://github.com/career-ops-hq/career-ops/commit/9741aab101831b43c1809f4e98fa89a774daa885))
* **keyword-match:** treat one mention as present ([#7606](https://github.com/career-ops-hq/career-ops/issues/7606)) ([b339dd2](https://github.com/career-ops-hq/career-ops/commit/b339dd22f7b268ba28154fb8fd8c2507ad0bc153))
* **personalization:** add the natural-level calibration section ([#7946](https://github.com/career-ops-hq/career-ops/issues/7946)) ([f30794f](https://github.com/career-ops-hq/career-ops/commit/f30794f2bfa5bf7a50c55cc9d94bf0baf71408d0))
* **pipeline:** keep keyboard cursor on reordered applications ([#8050](https://github.com/career-ops-hq/career-ops/issues/8050)) ([f042b41](https://github.com/career-ops-hq/career-ops/commit/f042b41f4d88bfa0059b56bb2e63b82d9ab5fda9))
* **report-view:** hide Apply button when status is Applied ([#7834](https://github.com/career-ops-hq/career-ops/issues/7834)) ([cd28491](https://github.com/career-ops-hq/career-ops/commit/cd28491caf99c812efec4dcb906bc531cc43a8a4))
* **report:** keep the opening lines when a report has no section break ([#7650](https://github.com/career-ops-hq/career-ops/issues/7650)) ([19850fa](https://github.com/career-ops-hq/career-ops/commit/19850fafa7f37f9e43df746f0d23377c102ca8d7))
* **schedule:** preserve the first daily run in a repeated hour ([#8053](https://github.com/career-ops-hq/career-ops/issues/8053)) ([7a49e14](https://github.com/career-ops-hq/career-ops/commit/7a49e140646e2c4538028ad4a3d39c52d005d6e3))
* **schedule:** resolve nonexistent daily times consistently ([#8089](https://github.com/career-ops-hq/career-ops/issues/8089)) ([74ec060](https://github.com/career-ops-hq/career-ops/commit/74ec060b5c1267f44f6863a1284ce38fedc4016e))
* **score-action:** treat a null or blank profile override as unset ([#8023](https://github.com/career-ops-hq/career-ops/issues/8023)) ([a0fde04](https://github.com/career-ops-hq/career-ops/commit/a0fde04186e9284b484a6ad5dbfa373cd073b380))
* **upload-name:** drop a mid-title parenthetical instead of cutting the role at it ([#8175](https://github.com/career-ops-hq/career-ops/issues/8175)) ([a07c66d](https://github.com/career-ops-hq/career-ops/commit/a07c66d3b65ea185345b78de15d621d0e57139fc))
* **url-key:** read fragment language params case-insensitively ([#7847](https://github.com/career-ops-hq/career-ops/issues/7847)) ([2f33c02](https://github.com/career-ops-hq/career-ops/commit/2f33c02992efec2e6ba0334dd3b83efca2e9a95e))
* **web:** date an Explore card the way the inbox does ([#7518](https://github.com/career-ops-hq/career-ops/issues/7518)) ([d197bb0](https://github.com/career-ops-hq/career-ops/commit/d197bb0660f4e4d5fe8b2ae9ce53b49f53c3cb7a))
* **web:** dedupe keyword chips across Unicode normalization forms ([#7878](https://github.com/career-ops-hq/career-ops/issues/7878)) ([a9744ac](https://github.com/career-ops-hq/career-ops/commit/a9744ac4bbd9d1d6b2473230d1ced9fe31a1bf92))
* **web:** drop evaluation instruction files left by a dead run ([#7649](https://github.com/career-ops-hq/career-ops/issues/7649)) ([ab97e86](https://github.com/career-ops-hq/career-ops/commit/ab97e861d512a0d6658c4367c4e1ff07b2750589))
* **web:** drop the orphan login loader and match the report loader's width ([#7153](https://github.com/career-ops-hq/career-ops/issues/7153)) ([f125806](https://github.com/career-ops-hq/career-ops/commit/f12580671f00cdb32b1572740586b64f2970fafd))
* **web:** honor the Explorer portals override ([#7880](https://github.com/career-ops-hq/career-ops/issues/7880)) ([6c02c6d](https://github.com/career-ops-hq/career-ops/commit/6c02c6dbe9fcaf3dc738e0a8f98b340464c1cd97))
* **web:** keep a follow-up cadence that is not a whole number ([#7759](https://github.com/career-ops-hq/career-ops/issues/7759)) ([1fb830f](https://github.com/career-ops-hq/career-ops/commit/1fb830f78d5b913086e9d13729b8ceefcdf0f7e9))
* **web:** keep the workplace policy when Explorer sends no chips ([#7892](https://github.com/career-ops-hq/career-ops/issues/7892)) ([fe19f15](https://github.com/career-ops-hq/career-ops/commit/fe19f15ca86e954be51762fd386c379cab9b0001)), closes [#7891](https://github.com/career-ops-hq/career-ops/issues/7891)
* **web:** preserve evaluation review and surface result actions ([#8130](https://github.com/career-ops-hq/career-ops/issues/8130)) ([4024310](https://github.com/career-ops-hq/career-ops/commit/402431035ec4a1f9fe191663a1926c856c7a44ab))
* **web:** preserve links when saving a shared CV or profile ([#7079](https://github.com/career-ops-hq/career-ops/issues/7079)) ([5a79696](https://github.com/career-ops-hq/career-ops/commit/5a79696bd7e35e2ccb0d3a0953659639634df37b))
* **web:** read a decimal-comma score as a decimal ([#7646](https://github.com/career-ops-hq/career-ops/issues/7646)) ([dde6af0](https://github.com/career-ops-hq/career-ops/commit/dde6af0defeb99eeb96b7e7ea0f660377a8886fa))
* **web:** read the workplace policy through CAREER_OPS_PORTALS ([#7896](https://github.com/career-ops-hq/career-ops/issues/7896)) ([dcc9032](https://github.com/career-ops-hq/career-ops/commit/dcc9032512afadd9a9864812149697e989b82f4d))
* **web:** report a failed cadence run on /followups instead of "missing" ([#7903](https://github.com/career-ops-hq/career-ops/issues/7903)) ([3478ba5](https://github.com/career-ops-hq/career-ops/commit/3478ba572020cc7b9c745f0240d1839a2a5ba73b)), closes [#7902](https://github.com/career-ops-hq/career-ops/issues/7902)
* **web:** restore cv.md wording for drifted bullets before the PDF fact gate ([#7482](https://github.com/career-ops-hq/career-ops/issues/7482)) ([37d6c9b](https://github.com/career-ops-hq/career-ops/commit/37d6c9bd4075945db459aaeec60ef360320d81ef))
* **web:** retry the apply checklist route on Try again ([#7898](https://github.com/career-ops-hq/career-ops/issues/7898)) ([064a413](https://github.com/career-ops-hq/career-ops/commit/064a413273b8ccfb240df6a2663365ce645a86bb)), closes [#7897](https://github.com/career-ops-hq/career-ops/issues/7897)
* **web:** return 400 for non-string date/channel in POST /api/followups/log ([#7782](https://github.com/career-ops-hq/career-ops/issues/7782)) ([#7833](https://github.com/career-ops-hq/career-ops/issues/7833)) ([984bf64](https://github.com/career-ops-hq/career-ops/commit/984bf647724cd0177b4a6d819ea912dd0e26f389))
* **web:** say what a CLI failure actually is ([#7472](https://github.com/career-ops-hq/career-ops/issues/7472)) ([f042fbd](https://github.com/career-ops-hq/career-ops/commit/f042fbd6559e73cafbf07ee7201c8998ceb7fa1f))
* **web:** send exit-1 server faults from core scripts to 500 ([#7866](https://github.com/career-ops-hq/career-ops/issues/7866)) ([b2c69e1](https://github.com/career-ops-hq/career-ops/commit/b2c69e181a3d1e918b100376c81bd04453558aba)), closes [#7863](https://github.com/career-ops-hq/career-ops/issues/7863)
* **web:** separate evaluation and application dates ([#7943](https://github.com/career-ops-hq/career-ops/issues/7943)) ([ff85fc2](https://github.com/career-ops-hq/career-ops/commit/ff85fc2a3b316c5fac0bca7f03477049a8bf76f5))
* **web:** show CV ingest setup errors ([#7879](https://github.com/career-ops-hq/career-ops/issues/7879)) ([21f1b5d](https://github.com/career-ops-hq/career-ops/commit/21f1b5d72253651758634edd4e2d4876616915ee))
* **web:** state the quoting rule under Explore's location boxes ([#7534](https://github.com/career-ops-hq/career-ops/issues/7534)) ([bb6c78d](https://github.com/career-ops-hq/career-ops/commit/bb6c78d02220d335d2aec39c31c73ffe0194bd86))
* **web:** surface post-submit actions and clarify follow-up retries ([#7669](https://github.com/career-ops-hq/career-ops/issues/7669)) ([e1c3c1c](https://github.com/career-ops-hq/career-ops/commit/e1c3c1c89bbd72f0c5f91fd26b425cf4f15067f9))
* **web:** surface the follow-up the CLI just scheduled, and name the status select ([#3709](https://github.com/career-ops-hq/career-ops/issues/3709)) ([521ed32](https://github.com/career-ops-hq/career-ops/commit/521ed32c26766c3f1a42a421381b4fa575f28429))
* **web:** tell a replaced transcript from an appended one on Windows ([#8059](https://github.com/career-ops-hq/career-ops/issues/8059)) ([077ec92](https://github.com/career-ops-hq/career-ops/commit/077ec9206c977293696e8511a979290f4c0e655a))
* **web:** tell the user why a refused data root stops the app ([#7991](https://github.com/career-ops-hq/career-ops/issues/7991)) ([2043205](https://github.com/career-ops-hq/career-ops/commit/2043205e049664ddc20226f10a3b18667f7af231))
* **web:** use the selected follow-up log for writes ([#7881](https://github.com/career-ops-hq/career-ops/issues/7881)) ([d221841](https://github.com/career-ops-hq/career-ops/commit/d221841d501e21e9b7da52eef3d243f19e0f47a5))

## [0.18.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.17.0...web-v0.18.0) (2026-11-10)


### Features

* **cli:** Add Oh My Pi (omp) host support ([#5804](https://github.com/career-ops-hq/career-ops/issues/5804)) ([b273441](https://github.com/career-ops-hq/career-ops/commit/b273441036e8209a1ad125d4f800f09e22b55d3c))
* **cv-facts:** block bullets whose verb drifted from their source bullet ([#1411](https://github.com/career-ops-hq/career-ops/issues/1411)) ([#6630](https://github.com/career-ops-hq/career-ops/issues/6630)) ([cb3e38c](https://github.com/career-ops-hq/career-ops/commit/cb3e38c7223ed3738e9ce4e044caf108ecc3c21b))
* **cv-templates:** add renderLint, a warning for what the renderer silently drops ([#5943](https://github.com/career-ops-hq/career-ops/issues/5943)) ([40e0531](https://github.com/career-ops-hq/career-ops/commit/40e05312ba9b3dbfac92d1f52239f85882a12f62))
* **linkedin:** add alert mail on the scan schedule ([#6112](https://github.com/career-ops-hq/career-ops/issues/6112)) ([51b16d3](https://github.com/career-ops-hq/career-ops/commit/51b16d38bc60e23898dc6b4577f748cb6dc6a264))
* **scan:** keep a posting close date and show it in the pipeline ([#6597](https://github.com/career-ops-hq/career-ops/issues/6597)) ([6360bbb](https://github.com/career-ops-hq/career-ops/commit/6360bbb4439ec915cfbad4147257360fcd52763f))
* **web:** browse CV templates on Config and choose the default ([#5945](https://github.com/career-ops-hq/career-ops/issues/5945)) ([290477e](https://github.com/career-ops-hq/career-ops/commit/290477eab6d6c19abecb2bedebe5af051d8bdedd))
* **web:** cover-letter templates on Config, same gallery as the CV ([#5961](https://github.com/career-ops-hq/career-ops/issues/5961)) ([868f665](https://github.com/career-ops-hq/career-ops/commit/868f6658c844feb1925371c0751f76122407769d))
* **web:** duplicate, rename and delete your own templates from the gallery ([#5962](https://github.com/career-ops-hq/career-ops/issues/5962)) ([4e7dadb](https://github.com/career-ops-hq/career-ops/commit/4e7dadb98774c8580f7dad26b49dbe3b5a7bf618))
* **web:** put LinkedIn and the filters under the inbox list ([#6611](https://github.com/career-ops-hq/career-ops/issues/6611)) ([9c417d2](https://github.com/career-ops-hq/career-ops/commit/9c417d25284ddae7f4912b712c42edac6f0f7eef))
* **web:** show real plan limits in the usage meter ([#6559](https://github.com/career-ops-hq/career-ops/issues/6559)) ([1aa939e](https://github.com/career-ops-hq/career-ops/commit/1aa939e20c8869c3c7b875145d3f2456b89316a8))
* **web:** sort the inbox and what's new by fit ([#6601](https://github.com/career-ops-hq/career-ops/issues/6601)) ([fd5de43](https://github.com/career-ops-hq/career-ops/commit/fd5de4343c2587051ec519e3d1335ab8e7311ece))


### Bug Fixes

* **apply:** refuse Norwegian submit wording in the never-submit guard ([#6629](https://github.com/career-ops-hq/career-ops/issues/6629)) ([fdd1a45](https://github.com/career-ops-hq/career-ops/commit/fdd1a4522131fe4a903d2b36f5cc44dafc000df3))
* **apply:** refuse Vietnamese submit wording inside a form in the never-submit guard ([#6661](https://github.com/career-ops-hq/career-ops/issues/6661)) ([a0c33a5](https://github.com/career-ops-hq/career-ops/commit/a0c33a51ce787a4b0f3c01d298238a4369c39677))
* **dedup:** keep one row for one posting ([#6602](https://github.com/career-ops-hq/career-ops/issues/6602)) ([a0e4f0a](https://github.com/career-ops-hq/career-ops/commit/a0e4f0afe53a94883105f61fa92d29f42f11d80f))
* name a missing data folder and fail unfinished doctor setup ([#6618](https://github.com/career-ops-hq/career-ops/issues/6618)) ([46f375f](https://github.com/career-ops-hq/career-ops/commit/46f375fa978803c53717aafbfb9294de59e8d92c))
* **pdf:** keep a warn-only page-budget overflow off the output path and out of the manifest ([#6458](https://github.com/career-ops-hq/career-ops/issues/6458)) ([c48d13e](https://github.com/career-ops-hq/career-ops/commit/c48d13e6e052b4846070963ffad9629556ea5412))
* **scan:** gate conditional workplace geography before Inbox admission ([#6484](https://github.com/career-ops-hq/career-ops/issues/6484)) ([14bfd95](https://github.com/career-ops-hq/career-ops/commit/14bfd9534b3ea98afabeff84b943d80616a4d62b))
* **status:** map Lapsed to Discarded ([#6598](https://github.com/career-ops-hq/career-ops/issues/6598)) ([3031470](https://github.com/career-ops-hq/career-ops/commit/30314706aabdde3e150e27cf2554b97aad36957f))
* **web:** a lost chat save no longer locks its own page out with 409 ([#6513](https://github.com/career-ops-hq/career-ops/issues/6513)) ([d7e9787](https://github.com/career-ops-hq/career-ops/commit/d7e97876a1d952c1c7912c72103b583bc77d9cef))
* **web:** ask before marking an application Applied ([#6600](https://github.com/career-ops-hq/career-ops/issues/6600)) ([794981f](https://github.com/career-ops-hq/career-ops/commit/794981f318c05085792ca63c38db27adf83ff4d9))
* **web:** avoid oversized evaluation prompts on Windows ([#6719](https://github.com/career-ops-hq/career-ops/issues/6719)) ([0c64497](https://github.com/career-ops-hq/career-ops/commit/0c644975943621e9281d8feb60e2b782d91ce57a))
* **web:** count each Claude message once in the usage meter ([#6558](https://github.com/career-ops-hq/career-ops/issues/6558)) ([a8edc16](https://github.com/career-ops-hq/career-ops/commit/a8edc166cc9f93816e18ce6cce6824f766a4af64))
* **web:** download the tailored CV and reveal it in the file manager ([#6596](https://github.com/career-ops-hq/career-ops/issues/6596)) ([b7703d5](https://github.com/career-ops-hq/career-ops/commit/b7703d5e5ecda5bc049b8a5272f7cac25c9fb2a7))
* **web:** keep keyboard focus inside the follow-up and bug report dialogs ([#6079](https://github.com/career-ops-hq/career-ops/issues/6079)) ([c35c383](https://github.com/career-ops-hq/career-ops/commit/c35c38389bb6b77ec3067d1d246d67a54c1c098f))
* **web:** keep QuickEvaluate on Today after setup ([#6669](https://github.com/career-ops-hq/career-ops/issues/6669)) ([24da28e](https://github.com/career-ops-hq/career-ops/commit/24da28e8307d19f3002cf32eb953ad990d71da95))
* **web:** keep tailored CV experience in reverse chronology ([#6483](https://github.com/career-ops-hq/career-ops/issues/6483)) ([9e1d62b](https://github.com/career-ops-hq/career-ops/commit/9e1d62b827114de8907d35cdbf68316c17043ac2))
* **web:** keep the version pill and Ask button inside the sidebar ([#6126](https://github.com/career-ops-hq/career-ops/issues/6126)) ([88c5fd3](https://github.com/career-ops-hq/career-ops/commit/88c5fd3647ee021b396c29c808e10e3fc943cedc))
* **web:** label the insights rate as a share of applications sent ([#6137](https://github.com/career-ops-hq/career-ops/issues/6137)) ([dc24bc3](https://github.com/career-ops-hq/career-ops/commit/dc24bc366f597954eac81e4fdd4f84cc000007f9))
* **web:** label the report archetype so it is not a second job title ([#6141](https://github.com/career-ops-hq/career-ops/issues/6141)) ([3259395](https://github.com/career-ops-hq/career-ops/commit/325939550333bf9903fe163f32f7903c0d80e92f))
* **web:** link Today to the rest of the follow-ups ([#6115](https://github.com/career-ops-hq/career-ops/issues/6115)) ([2bad97a](https://github.com/career-ops-hq/career-ops/commit/2bad97a888ab0514aee24f27214172fb6e3852ec))
* **web:** open the Studio from the HTML path stored in pdf-index ([#6550](https://github.com/career-ops-hq/career-ops/issues/6550)) ([da64912](https://github.com/career-ops-hq/career-ops/commit/da6491238330b035df86a25b7ea327cbdf7b01cc))
* **web:** paste the tailored resume on the apply checklist ([#6776](https://github.com/career-ops-hq/career-ops/issues/6776)) ([545df87](https://github.com/career-ops-hq/career-ops/commit/545df87f0c9786709630b12ebb37745bf9b7be44))
* **web:** polish Today, Pipeline load, and job 404s ([#6619](https://github.com/career-ops-hq/career-ops/issues/6619)) ([7567a05](https://github.com/career-ops-hq/career-ops/commit/7567a05e532b07355cac4f12a5c15d5e9111b053))
* **web:** rank the week's matches before paging them ([#6783](https://github.com/career-ops-hq/career-ops/issues/6783)) ([d5b579a](https://github.com/career-ops-hq/career-ops/commit/d5b579a6c31a369f07f4da6492c4d897edd8d5c5))
* **web:** read script-rendered JDs before the evaluate worker starts ([#6604](https://github.com/career-ops-hq/career-ops/issues/6604)) ([e56ab08](https://github.com/career-ops-hq/career-ops/commit/e56ab0833c00bc075c59f87fad026801b07bbf27))
* **web:** refuse Workday, iCIMS, and UKG before opening a browser ([#6595](https://github.com/career-ops-hq/career-ops/issues/6595)) ([829ddc0](https://github.com/career-ops-hq/career-ops/commit/829ddc07fdca442ba7cf5ecb47b35b79bde75fa8))
* **web:** show evaluation stops as unscored review outcomes ([#6496](https://github.com/career-ops-hq/career-ops/issues/6496)) ([8ed548b](https://github.com/career-ops-hq/career-ops/commit/8ed548b9d5594884fa2c0b5ed9861492d17c2ece))
* **web:** show the CLI's own stderr when a run exits cleanly with no output ([#6579](https://github.com/career-ops-hq/career-ops/issues/6579)) ([d776aa9](https://github.com/career-ops-hq/career-ops/commit/d776aa917c4df689c1a031ecdc9cd75c1c10a959))
* **web:** show the real PDF render failure, not the warnings printed before it ([#6624](https://github.com/career-ops-hq/career-ops/issues/6624)) ([d8f0ab5](https://github.com/career-ops-hq/career-ops/commit/d8f0ab551d5d4c1c19d073442ccd97751372b11e))
* **web:** spill oversized agent prompts to a file instead of argv ([#6743](https://github.com/career-ops-hq/career-ops/issues/6743)) ([80033a1](https://github.com/career-ops-hq/career-ops/commit/80033a13641b058b4ecea425d2528e161713db1b))
* **web:** stop printing the conversion rate on the volume funnel ([#6136](https://github.com/career-ops-hq/career-ops/issues/6136)) ([637e3f5](https://github.com/career-ops-hq/career-ops/commit/637e3f580ccb106a0257f292c158a44133f48931))
* **web:** stop the CV review from saying it already saved ([#6108](https://github.com/career-ops-hq/career-ops/issues/6108)) ([2726d66](https://github.com/career-ops-hq/career-ops/commit/2726d6640f5b906f39d5cde453daad6b2c55d339))
* **web:** the logo route's curated lookup guessed an un-folded domain first ([#6711](https://github.com/career-ops-hq/career-ops/issues/6711)) ([dff7000](https://github.com/career-ops-hq/career-ops/commit/dff70003b19322e86a745399df5f1e7e9d33ea1b))
* **web:** undo the last CV Studio edit ([#6183](https://github.com/career-ops-hq/career-ops/issues/6183)) ([dc5e25e](https://github.com/career-ops-hq/career-ops/commit/dc5e25e384c1a24627a5972b0d11e642f9bdd610))


### Performance Improvements

* **web:** memoize tracker rows so one interaction re-renders only rows that changed ([#6058](https://github.com/career-ops-hq/career-ops/issues/6058)) ([e83160c](https://github.com/career-ops-hq/career-ops/commit/e83160c1705a44bcdb83b93be1f55757589662aa))
* **web:** mount only the pipeline rows on screen ([#6093](https://github.com/career-ops-hq/career-ops/issues/6093)) ([aa0e77f](https://github.com/career-ops-hq/career-ops/commit/aa0e77fb909b8b0326318dcd9f8cee3f2ff471e7))
* **web:** reuse the parsed tracker, inbox and scan history while the file is unchanged ([#6104](https://github.com/career-ops-hq/career-ops/issues/6104)) ([94a244e](https://github.com/career-ops-hq/career-ops/commit/94a244ed332cf5c9dbb02c62746fd5b0a25d455e))

## [0.17.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.16.0...web-v0.17.0) (2026-11-05)


### Features

* **apply:** upload the tailored CV under a recruiter-facing file name ([#6399](https://github.com/career-ops-hq/career-ops/issues/6399)) ([#6478](https://github.com/career-ops-hq/career-ops/issues/6478)) ([a889bff](https://github.com/career-ops-hq/career-ops/commit/a889bff5951a46e900317790361ac9655a7c774c))
* **cv:** reject stock resume wording the candidate did not write ([#6178](https://github.com/career-ops-hq/career-ops/issues/6178)) ([f9ba76b](https://github.com/career-ops-hq/career-ops/commit/f9ba76ba5dcab44cd47170439778c09b5f7e395a))
* **linkedin:** paste job alerts without a Google account ([#6096](https://github.com/career-ops-hq/career-ops/issues/6096)) ([5f96824](https://github.com/career-ops-hq/career-ops/commit/5f9682406a80da0e1bede04a1e6b1347e6362561))
* **reports:** write the Machine Summary as the last report section ([#6157](https://github.com/career-ops-hq/career-ops/issues/6157)) ([89cccea](https://github.com/career-ops-hq/career-ops/commit/89cccea4744fb27dc712cdff0bc0782b1c244a6b))
* **scan:** optional years-of-experience filter read from the JD (closes [#6153](https://github.com/career-ops-hq/career-ops/issues/6153)) ([#6154](https://github.com/career-ops-hq/career-ops/issues/6154)) ([0c4b1e7](https://github.com/career-ops-hq/career-ops/commit/0c4b1e719bb760e2c210aa276b961a55e40f296e))
* **web:** choose full or focused job evaluations ([#5917](https://github.com/career-ops-hq/career-ops/issues/5917)) ([5cc2b21](https://github.com/career-ops-hq/career-ops/commit/5cc2b2142d87702797f24e6cdc96fb74d851bf13))
* **web:** import PDF and TeX CVs from the editor ([#6238](https://github.com/career-ops-hq/career-ops/issues/6238)) ([d0a1dfe](https://github.com/career-ops-hq/career-ops/commit/d0a1dfe7aadc5c2706fcee9b3c511a54da0f0f7f))
* **web:** jump to any page or application with Ctrl+K ([#6084](https://github.com/career-ops-hq/career-ops/issues/6084)) ([c45f766](https://github.com/career-ops-hq/career-ops/commit/c45f766915bfd677df987feb4a651203bcab38df))
* **web:** save a pipeline view, including a score floor ([#6103](https://github.com/career-ops-hq/career-ops/issues/6103)) ([34bff2e](https://github.com/career-ops-hq/career-ops/commit/34bff2e7f648524d3dea5eaf231a4e82e2886d6a))
* **web:** set tracker status from the keyboard ([#6102](https://github.com/career-ops-hq/career-ops/issues/6102)) ([2a80eb4](https://github.com/career-ops-hq/career-ops/commit/2a80eb434b3a78d088c4e29977ebf9d21080f6f1))
* **web:** show a tailored-resume column in the Pipeline table ([#6341](https://github.com/career-ops-hq/career-ops/issues/6341)) ([3604713](https://github.com/career-ops-hq/career-ops/commit/360471369351f68fafe1122c5726669422f916c2)), closes [#6338](https://github.com/career-ops-hq/career-ops/issues/6338)
* **web:** skip and save inbox rows from the keyboard ([#6101](https://github.com/career-ops-hq/career-ops/issues/6101)) ([917d60b](https://github.com/career-ops-hq/career-ops/commit/917d60b5656e64c8f5097037b8e4501f2e8ed082))
* **web:** undo a Skip or Applied from the Today decision cards ([#5769](https://github.com/career-ops-hq/career-ops/issues/5769)) ([47f236f](https://github.com/career-ops-hq/career-ops/commit/47f236f2fdfcdc2582ae3d7cccdf2ecd18471ddd))


### Bug Fixes

* **followups:** list the most overdue follow-up first within each urgency ([#6073](https://github.com/career-ops-hq/career-ops/issues/6073)) ([c75b240](https://github.com/career-ops-hq/career-ops/commit/c75b240b06104c0cbb28822c10b832b7f87b6bff))
* **modes/tr:** write English report header labels and unfreeze is-ilani.md ([#3828](https://github.com/career-ops-hq/career-ops/issues/3828)) ([#5845](https://github.com/career-ops-hq/career-ops/issues/5845)) ([7d2588a](https://github.com/career-ops-hq/career-ops/commit/7d2588a0b0d30ef18f019bd78afd25195ef88ffb))
* **rank:** run npm-installed agent CLIs on Windows ([#5787](https://github.com/career-ops-hq/career-ops/issues/5787)) ([1a03532](https://github.com/career-ops-hq/career-ops/commit/1a03532c65adea6f563fb9f8ebb0c3470aa29108))
* remove evaluated jobs from the pending inbox ([#5906](https://github.com/career-ops-hq/career-ops/issues/5906)) ([b911da4](https://github.com/career-ops-hq/career-ops/commit/b911da438293af3396847ccba2be96319db7c21e))
* **web/explore:** preserve posting dates when adding to pipeline ([#5690](https://github.com/career-ops-hq/career-ops/issues/5690)) ([b326f22](https://github.com/career-ops-hq/career-ops/commit/b326f22baa7ffce740a425e076df164137713c31))
* **web:** a breakdown bucket nothing was submitted from shows no conversion rate ([#5875](https://github.com/career-ops-hq/career-ops/issues/5875)) ([1366774](https://github.com/career-ops-hq/career-ops/commit/136677488def5252b74fe73a3b98ac6eb3a47906))
* **web:** add a Skip to content link for keyboard users ([#6063](https://github.com/career-ops-hq/career-ops/issues/6063)) ([0c91005](https://github.com/career-ops-hq/career-ops/commit/0c910052bd6057c591aa53385973c309ed194ebb))
* **web:** announce why an analytics rate shows a dash ([#6239](https://github.com/career-ops-hq/career-ops/issues/6239)) ([d71716f](https://github.com/career-ops-hq/career-ops/commit/d71716f3bc32173f71415fea164994d7c46c0c58)), closes [#5969](https://github.com/career-ops-hq/career-ops/issues/5969)
* **web:** count CV preview pages from the content ([#6180](https://github.com/career-ops-hq/career-ops/issues/6180)) ([2a0e05e](https://github.com/career-ops-hq/career-ops/commit/2a0e05e5e4e01559b5f52355139b5479ca2bc98e))
* **web:** darken light-mode status text so it clears WCAG AA ([#6078](https://github.com/career-ops-hq/career-ops/issues/6078)) ([8629c18](https://github.com/career-ops-hq/career-ops/commit/8629c18525fd64cf93f8438efdbc470be34cff91))
* **web:** declare the full NODE_ENGINES range in web's engines ([#5993](https://github.com/career-ops-hq/career-ops/issues/5993)) ([5ba0cda](https://github.com/career-ops-hq/career-ops/commit/5ba0cda1757ad0d2bf22e58058c04042abdf97c3))
* **web:** disable automatic agent-rules generation in next.config.mjs ([#6150](https://github.com/career-ops-hq/career-ops/issues/6150)) ([6e795a7](https://github.com/career-ops-hq/career-ops/commit/6e795a78c2a5f508c1663c0649fed1810229dc53))
* **web:** do not cache a failed logo lookup as a permanent miss ([#5903](https://github.com/career-ops-hq/career-ops/issues/5903)) ([60b8800](https://github.com/career-ops-hq/career-ops/commit/60b88000bc9dd95e5921d05b44d356c149cf819b))
* **web:** do not flag an empty install as a CV with no skills ([#6046](https://github.com/career-ops-hq/career-ops/issues/6046)) ([d02c718](https://github.com/career-ops-hq/career-ops/commit/d02c718b8e38658e8487a2138de0fabef742a8fb))
* **web:** explain a missing portals.yml before the health check ([#6109](https://github.com/career-ops-hq/career-ops/issues/6109)) ([ba97fbe](https://github.com/career-ops-hq/career-ops/commit/ba97fbe48204b75b1f7d4221b923542cca722c80))
* **web:** hide Config choices that do not work yet ([#6122](https://github.com/career-ops-hq/career-ops/issues/6122)) ([f76924d](https://github.com/career-ops-hq/career-ops/commit/f76924d6091c07ebbf8759479f9b172141f30273))
* **web:** keep CV edits and show when they are saved ([#6179](https://github.com/career-ops-hq/career-ops/issues/6179)) ([e922a6e](https://github.com/career-ops-hq/career-ops/commit/e922a6e26868d0c3f2b466a5988823abed9dd0bb))
* **web:** keep cv preview header lines on their own lines ([#6068](https://github.com/career-ops-hq/career-ops/issues/6068)) ([1bf9bb9](https://github.com/career-ops-hq/career-ops/commit/1bf9bb94692a07b75ae270b2960defbc5df67bcd))
* **web:** keep empty tracker copy when filters are active ([#6298](https://github.com/career-ops-hq/career-ops/issues/6298)) ([47f33a0](https://github.com/career-ops-hq/career-ops/commit/47f33a047342eb3a239a6d704db3017fda50f954))
* **web:** keep pipeline and follow-up search in the URL ([#6060](https://github.com/career-ops-hq/career-ops/issues/6060)) ([3f409aa](https://github.com/career-ops-hq/career-ops/commit/3f409aa816916715f5049ad5bdf8677cf9451b81))
* **web:** keep profile.yml comments on profile and cadence saves ([#5678](https://github.com/career-ops-hq/career-ops/issues/5678)) ([95813f3](https://github.com/career-ops-hq/career-ops/commit/95813f3fd4b8edf125047844f89c080bbd3feda8))
* **web:** keep the app shell on unreadable and missing reports ([#6075](https://github.com/career-ops-hq/career-ops/issues/6075)) ([5e2c28f](https://github.com/career-ops-hq/career-ops/commit/5e2c28f873035429a92f3ebcb320c3c872071691))
* **web:** keep the example person out of a first profile ([#6359](https://github.com/career-ops-hq/career-ops/issues/6359)) ([480b44b](https://github.com/career-ops-hq/career-ops/commit/480b44ba6ac5d7076377ceba4e26683f4d0454ce))
* **web:** keep the follow-ups table in place while the cadence loads ([#6074](https://github.com/career-ops-hq/career-ops/issues/6074)) ([91fb762](https://github.com/career-ops-hq/career-ops/commit/91fb762e87aa1c651c34300ade59b3b8d807ba29))
* **web:** keep the last CV Studio edit when you leave ([#6182](https://github.com/career-ops-hq/career-ops/issues/6182)) ([444d4e8](https://github.com/career-ops-hq/career-ops/commit/444d4e87fed01be6b8fad55e71081d775723678c))
* **web:** keep your place when a Pipeline back link returns to the list ([#6072](https://github.com/career-ops-hq/career-ops/issues/6072)) ([dc2e2b7](https://github.com/career-ops-hq/career-ops/commit/dc2e2b7fc707d370205906bc64da8d6ee4de2227))
* **web:** launch every remaining web child process without a console ([#5902](https://github.com/career-ops-hq/career-ops/issues/5902)) ([b802349](https://github.com/career-ops-hq/career-ops/commit/b802349868ca86b3c352af716d98ee16ffdc680c))
* **web:** launch the six analytics routes with process.execPath and windowsHide ([#5900](https://github.com/career-ops-hq/career-ops/issues/5900)) ([91d0d07](https://github.com/career-ops-hq/career-ops/commit/91d0d07ba1978a17d3bc5c98d4fd1320c212fda4))
* **web:** lead Today with the queue once there is work ([#6114](https://github.com/career-ops-hq/career-ops/issues/6114)) ([0a87359](https://github.com/career-ops-hq/career-ops/commit/0a873593316c9eeec54072233361b4a17114538a))
* **web:** never overwrite an unreadable modes/_profile.md with a stub ([#5839](https://github.com/career-ops-hq/career-ops/issues/5839)) ([824dc51](https://github.com/career-ops-hq/career-ops/commit/824dc51b3f3c7935655f1fc254ff20a78f2a5ca9))
* **web:** offer Generate when a marked CV has no file ([#6116](https://github.com/career-ops-hq/career-ops/issues/6116)) ([ef9006f](https://github.com/career-ops-hq/career-ops/commit/ef9006fa3665385095ece50263b55c004ee77106))
* **web:** onboarding offers the assistant only when a CLI can run ([#6432](https://github.com/career-ops-hq/career-ops/issues/6432)) ([5236b3a](https://github.com/career-ops-hq/career-ops/commit/5236b3a99d1737f91458d413b7087bb9b0312275))
* **web:** open CV Studio on the row's own report, not the row number's ([#6340](https://github.com/career-ops-hq/career-ops/issues/6340)) ([1772d4b](https://github.com/career-ops-hq/career-ops/commit/1772d4bbe75f087bc26b2541405c8d007da2883f))
* **web:** paint brand text with the brand-text token ([#6081](https://github.com/career-ops-hq/career-ops/issues/6081)) ([de1ab91](https://github.com/career-ops-hq/career-ops/commit/de1ab9133a694991419a9031d8eedf3fc391db91))
* **web:** persist the Config CLI pick from an effect, not the setCliId updater ([#6034](https://github.com/career-ops-hq/career-ops/issues/6034)) ([2d6d83b](https://github.com/career-ops-hq/career-ops/commit/2d6d83b02c6a22652791a306c2a661ada884a6fa))
* **web:** pin the Homebrew opt path in the scan schedule so brew upgrade does not break it ([#6375](https://github.com/career-ops-hq/career-ops/issues/6375)) ([907422a](https://github.com/career-ops-hq/career-ops/commit/907422a91f62da3667bd03cc7e94c1b1b9fe26ac))
* **web:** print reports without app chrome, collapsed sections or dark text ([#6067](https://github.com/career-ops-hq/career-ops/issues/6067)) ([3e0d298](https://github.com/career-ops-hq/career-ops/commit/3e0d2981fb57375809c533e89775e6e41410e48f))
* **web:** read Node's bracketed error code as a scan failure cause ([#5996](https://github.com/career-ops-hq/career-ops/issues/5996)) ([4814e80](https://github.com/career-ops-hq/career-ops/commit/4814e80cfd40776af7aa525bfbc6ae354ebcfb47))
* **web:** read report headers saved with Windows line endings ([#6052](https://github.com/career-ops-hq/career-ops/issues/6052)) ([19f1826](https://github.com/career-ops-hq/career-ops/commit/19f1826492bc9321a59bb3fe10fafeaea10a67dd))
* **web:** recognise Chinese legitimacy tiers in the apply line and badge tone ([#5925](https://github.com/career-ops-hq/career-ops/issues/5925)) ([7383ee7](https://github.com/career-ops-hq/career-ops/commit/7383ee77abf520e8a1cd07980ce630abaaa95fa1))
* **web:** refresh config consumers after same-tab saves ([#5807](https://github.com/career-ops-hq/career-ops/issues/5807)) ([a66df7f](https://github.com/career-ops-hq/career-ops/commit/a66df7fc78905da72c03a5379ac2cc871a317c1e))
* **web:** refresh documents when job completes ([#6435](https://github.com/career-ops-hq/career-ops/issues/6435)) ([0184805](https://github.com/career-ops-hq/career-ops/commit/0184805d575f6e25eb780623b34e6e1087b157a9))
* **web:** refuse a cadence save from a tab that loaded an older profile ([#6053](https://github.com/career-ops-hq/career-ops/issues/6053)) ([7b517c5](https://github.com/career-ops-hq/career-ops/commit/7b517c5ad6ff2e99143adc305d8bd3fb1e6c6319))
* **web:** remove the grey strip on the right edge of every desktop page ([#6064](https://github.com/career-ops-hq/career-ops/issues/6064)) ([53604f6](https://github.com/career-ops-hq/career-ops/commit/53604f68fabfe0803f468d35823637b7b41d0ad0))
* **web:** render CV studio preview markdown inside the page ([#6181](https://github.com/career-ops-hq/career-ops/issues/6181)) ([6292c19](https://github.com/career-ops-hq/career-ops/commit/6292c1967d2af786080ebfda88d6ca3647ad804e))
* **web:** resolve custom CV templates from data root ([#6324](https://github.com/career-ops-hq/career-ops/issues/6324)) ([74054e6](https://github.com/career-ops-hq/career-ops/commit/74054e65e6778c7e2132c366275d98e9334e4e3f))
* **web:** resolve the A-H evaluation modes of modes/sg and modes/vi ([#5707](https://github.com/career-ops-hq/career-ops/issues/5707)) ([0f8f93a](https://github.com/career-ops-hq/career-ops/commit/0f8f93a1a20eda9f0d42abcc5e22cfe754dffc4c))
* **web:** run core scripts and read system files from the checkout, not the data root ([#4430](https://github.com/career-ops-hq/career-ops/issues/4430)) ([c6fec47](https://github.com/career-ops-hq/career-ops/commit/c6fec475f3208141a7265c08d25239646c5f7c57))
* **web:** show a second posting with the same title in What's New ([#6148](https://github.com/career-ops-hq/career-ops/issues/6148)) ([f421868](https://github.com/career-ops-hq/career-ops/commit/f4218685548733173315ce499b4999a9da9efbf4))
* **web:** show Open on the follow-up report link ([#6120](https://github.com/career-ops-hq/career-ops/issues/6120)) ([b74dbbf](https://github.com/career-ops-hq/career-ops/commit/b74dbbfd42837ac7116e35055e1de304ae807bb9))
* **web:** show the quality-threshold reasoning when the core recommends no cutoff ([#5876](https://github.com/career-ops-hq/career-ops/issues/5876)) ([43066a4](https://github.com/career-ops-hq/career-ops/commit/43066a48a5d9a59fe7ceeed52a1db217f76d5579))
* **web:** show unknown statuses instead of counting them as evaluated ([#6129](https://github.com/career-ops-hq/career-ops/issues/6129)) ([6b2507a](https://github.com/career-ops-hq/career-ops/commit/6b2507a8c4a1e824054078515f1ba210c92da0e7))
* **web:** show what the tracker search filtered and how to undo it ([#6065](https://github.com/career-ops-hq/career-ops/issues/6065)) ([7396388](https://github.com/career-ops-hq/career-ops/commit/73963880fb2439d21435284e8bebea7a73981b63))
* **web:** state the project Node floor (22.13) in web's engines ([#5928](https://github.com/career-ops-hq/career-ops/issues/5928)) ([3f7a280](https://github.com/career-ops-hq/career-ops/commit/3f7a2802642d010797e667ac300672c174b57d91))
* **web:** tell an empty tracker apart from a search with no matches ([#6054](https://github.com/career-ops-hq/career-ops/issues/6054)) ([3e5df61](https://github.com/career-ops-hq/career-ops/commit/3e5df61561d50db1f21fe9085aa64b07a89b2b9d))
* **web:** title the empty Documents page and name the next step ([#6121](https://github.com/career-ops-hq/career-ops/issues/6121)) ([148be0f](https://github.com/career-ops-hq/career-ops/commit/148be0f43cbb57f2f84c677a8f0dd18ccc838964))
* **web:** treat a non-JSON rewrite response as a failed rewrite ([#6405](https://github.com/career-ops-hq/career-ops/issues/6405)) ([202befe](https://github.com/career-ops-hq/career-ops/commit/202befeac775cdb9d95e316da1712df7b6d1a13b))
* **web:** treat a one-job CV as ready and lead first-run with setup files ([#6118](https://github.com/career-ops-hq/career-ops/issues/6118)) ([0ce892e](https://github.com/career-ops-hq/career-ops/commit/0ce892e19727164b54c9c5915b71db01daf77180))
* **web:** use the visible label as the accessible name ([#6080](https://github.com/career-ops-hq/career-ops/issues/6080)) ([445c0d3](https://github.com/career-ops-hq/career-ops/commit/445c0d35c2043f1f1362cc27cee5342762c1b4f4))


### Performance Improvements

* **web:** keep one browser for dashboard PDF export ([#6177](https://github.com/career-ops-hq/career-ops/issues/6177)) ([7915e6e](https://github.com/career-ops-hq/career-ops/commit/7915e6e3129c07218ecec501761ccd92a7ce4476))
* **web:** load the assistant's markdown renderer only when the console opens ([#6059](https://github.com/career-ops-hq/career-ops/issues/6059)) ([5f2824c](https://github.com/career-ops-hq/career-ops/commit/5f2824c6287a9a96cc957792d595566214ffc8bf))
* **web:** send Explore only the fields it matches on ([#6089](https://github.com/career-ops-hq/career-ops/issues/6089)) ([91be704](https://github.com/career-ops-hq/career-ops/commit/91be7046af517b9abb98eef34ab231a05da0d884))
* **web:** stop re-reading the tracker for every row on Search stats ([#6066](https://github.com/career-ops-hq/career-ops/issues/6066)) ([f69babb](https://github.com/career-ops-hq/career-ops/commit/f69babb8800cd8f7d9e342984345baa99803654c))

## [0.16.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.15.0...web-v0.16.0) (2026-10-23)


### Features

* **debrief:** update score, contacts, and the next follow-up after a debrief ([#5509](https://github.com/career-ops-hq/career-ops/issues/5509)) ([43bd09e](https://github.com/career-ops-hq/career-ops/commit/43bd09e6860fbeb1300f582fffd34c5d666d7ae9))
* **explore:** add an opt-in China employer discovery preset ([#5431](https://github.com/career-ops-hq/career-ops/issues/5431)) ([4fa03ae](https://github.com/career-ops-hq/career-ops/commit/4fa03aef3ea8810fbff9d41777e8585023b88683))
* remember the agent CLI for doctor, the ranker and the web ([#5467](https://github.com/career-ops-hq/career-ops/issues/5467)) ([79965b3](https://github.com/career-ops-hq/career-ops/commit/79965b3c7878777d9b219d82efe7be2363197407))
* **reports:** show the decision line in translated reports ([#5500](https://github.com/career-ops-hq/career-ops/issues/5500)) ([fd16c50](https://github.com/career-ops-hq/career-ops/commit/fd16c50d9afedcd08e5a406d1b491541c7c65d75))
* **web:** add an apply checklist page for each application ([#5131](https://github.com/career-ops-hq/career-ops/issues/5131)) ([45dff32](https://github.com/career-ops-hq/career-ops/commit/45dff32688963da15370d5d651cf863f7448deee))
* **web:** add the cv studio page to review and customize a tailored cv ([#5233](https://github.com/career-ops-hq/career-ops/issues/5233)) ([fab622e](https://github.com/career-ops-hq/career-ops/commit/fab622e2bc8db72310f59a1a256a629d049f3f5e))
* **web:** download the shown Pipeline rows as a CSV file ([#5625](https://github.com/career-ops-hq/career-ops/issues/5625)) ([040ce2d](https://github.com/career-ops-hq/career-ops/commit/040ce2d404cd76236ddab77b36c5b28a23fcbca3))
* **web:** pdf-ready and follow-up seed actions for the apply checklist ([#5304](https://github.com/career-ops-hq/career-ops/issues/5304)) ([0818cae](https://github.com/career-ops-hq/career-ops/commit/0818cae8ce2120058078c8493edf01cdfb71fb83))
* **web:** rewrite a single cv studio bullet with the user's ai cli ([#5234](https://github.com/career-ops-hq/career-ops/issues/5234)) ([cd9ce14](https://github.com/career-ops-hq/career-ops/commit/cd9ce14011f3a698ea5317022496a017316afa26))
* **web:** scheduled scans on macOS and Linux ([#5401](https://github.com/career-ops-hq/career-ops/issues/5401)) ([02a5902](https://github.com/career-ops-hq/career-ops/commit/02a59029a7060fa0f9bbbf53413f3725e5e1747c))


### Bug Fixes

* **apply:** keep apply inside the project and off the user's Chrome ([#5499](https://github.com/career-ops-hq/career-ops/issues/5499)) ([60a68d4](https://github.com/career-ops-hq/career-ops/commit/60a68d4912db3d3f27a32be09b52db71b35db6da))
* **apply:** keep failed CV uploads out of other file fields ([#5089](https://github.com/career-ops-hq/career-ops/issues/5089)) ([4eb3cba](https://github.com/career-ops-hq/career-ops/commit/4eb3cbacf4171bca7afc60b16cd539b4249627ca))
* **doctor:** diagnose half-filled profile sections using core sectionState ([#5126](https://github.com/career-ops-hq/career-ops/issues/5126)) ([#5311](https://github.com/career-ops-hq/career-ops/issues/5311)) ([afefa44](https://github.com/career-ops-hq/career-ops/commit/afefa4408e9fb4357340c26a5b0b2180a2c6774a))
* **status:** stop web and dashboard Interview moves timing out on the JD archive ([#5487](https://github.com/career-ops-hq/career-ops/issues/5487)) ([e017968](https://github.com/career-ops-hq/career-ops/commit/e017968947152c9cc08186193e7b64816e17666e))
* **tracker:** read report links through the shared parser so parentheses survive ([#5482](https://github.com/career-ops-hq/career-ops/issues/5482)) ([#5483](https://github.com/career-ops-hq/career-ops/issues/5483)) ([ea3ede6](https://github.com/career-ops-hq/career-ops/commit/ea3ede6e94ca61a96bfa1ebdd967788473d5dcda))
* treat comment-only YAML config as empty instead of crashing ([#5464](https://github.com/career-ops-hq/career-ops/issues/5464)) ([9769f2a](https://github.com/career-ops-hq/career-ops/commit/9769f2ad4c49dc5e141079551a8dcb5b63b09c63))
* **web/apply:** insert typed text instead of pressing keys, so a line break never submits ([#5770](https://github.com/career-ops-hq/career-ops/issues/5770)) ([1f82b2f](https://github.com/career-ops-hq/career-ops/commit/1f82b2fbc57008c6ae8786f86fe1c0d33179e1e4))
* **web/scheduled:** record why a scheduled scan failed, not its first progress line ([#5661](https://github.com/career-ops-hq/career-ops/issues/5661)) ([889bdf3](https://github.com/career-ops-hq/career-ops/commit/889bdf3f995cffd215cb82122e46027aa8460b9d))
* **web:** a rate with nothing applied is absent, not 0.0% ([#5371](https://github.com/career-ops-hq/career-ops/issues/5371)) ([ffcb79b](https://github.com/career-ops-hq/career-ops/commit/ffcb79b1fc4ed2efe8b4f88e2596ed805beac5cc))
* **web:** a vendor rate from one application is not a rate ([#5372](https://github.com/career-ops-hq/career-ops/issues/5372)) ([9ad6a3e](https://github.com/career-ops-hq/career-ops/commit/9ad6a3e8bf7117e5281df3d0909ba30174bb4e3b))
* **web:** align URL hostname normalization with core ([#5532](https://github.com/career-ops-hq/career-ops/issues/5532)) ([2beeeb3](https://github.com/career-ops-hq/career-ops/commit/2beeeb30ce1e26b4f1d6202df4ffa0ff104af502))
* **web:** confirm before remember writes to the profile ([#5456](https://github.com/career-ops-hq/career-ops/issues/5456)) ([c6800db](https://github.com/career-ops-hq/career-ops/commit/c6800db4c333bd569033febe37aa9bd29ce27c83))
* **web:** cut redundant tracker row tab stops ([#5361](https://github.com/career-ops-hq/career-ops/issues/5361)) ([2e3e1f2](https://github.com/career-ops-hq/career-ops/commit/2e3e1f2e070f9fc33fe3610f9b7b25bb706567ff))
* **web:** drop known AI Explore offers on the server, not in the browser ([#5502](https://github.com/career-ops-hq/career-ops/issues/5502)) ([ddcb459](https://github.com/career-ops-hq/career-ops/commit/ddcb459f102c0c6ce3f02e84bb8cca1d6cf3efaf))
* **web:** expose Assistant request feedback and reply access ([#5245](https://github.com/career-ops-hq/career-ops/issues/5245)) ([35788de](https://github.com/career-ops-hq/career-ops/commit/35788de02abd364710830b58bc5b4ebe5da4faf8))
* **web:** expose worker state and coalesce terminal feedback ([#5356](https://github.com/career-ops-hq/career-ops/issues/5356)) ([4fe6ef5](https://github.com/career-ops-hq/career-ops/commit/4fe6ef5f1b855472b07e31ab89cd2d580c477b61))
* **web:** group a flagged posting on Today the way its report labels it ([#5332](https://github.com/career-ops-hq/career-ops/issues/5332)) ([7ac3233](https://github.com/career-ops-hq/career-ops/commit/7ac3233ccb6e3c23a6d654e63975898b88ef3828)), closes [#5300](https://github.com/career-ops-hq/career-ops/issues/5300)
* **web:** honor CAREER_OPS_PORTALS on portals page and API ([#5360](https://github.com/career-ops-hq/career-ops/issues/5360)) ([0013c09](https://github.com/career-ops-hq/career-ops/commit/0013c09ea46f6964e86ab917ac3d4582611735a9))
* **web:** keep an extracted posting url intact ([#5149](https://github.com/career-ops-hq/career-ops/issues/5149)) ([d91bbf2](https://github.com/career-ops-hq/career-ops/commit/d91bbf296aa10f95c6f0d3d219d258f384ec3ac9))
* **web:** keep portals.yml comments when /api/portals saves the role filters ([#5646](https://github.com/career-ops-hq/career-ops/issues/5646)) ([858cd44](https://github.com/career-ops-hq/career-ops/commit/858cd44bac9e4a489a5317c66b8632f39b260487))
* **web:** keep tracker search typing responsive on a large tracker ([#5504](https://github.com/career-ops-hq/career-ops/issues/5504)) ([6b5f91e](https://github.com/career-ops-hq/career-ops/commit/6b5f91ec3c00ff200c4161f52c4bcc1e76ba2e8f))
* **web:** match ai and pm as whole words when bucketing archetypes ([#5152](https://github.com/career-ops-hq/career-ops/issues/5152)) ([cd0a448](https://github.com/career-ops-hq/career-ops/commit/cd0a4486ef308b54f8811b67e6247277425460ef))
* **web:** match padded pipeline ids to tracker rows numerically ([#5156](https://github.com/career-ops-hq/career-ops/issues/5156)) ([37edc27](https://github.com/career-ops-hq/career-ops/commit/37edc277ac6020b8d1a7c162a4488471000f3b76))
* **web:** move the scheduled-jobs and chat locks onto the shared directory-lock protocol ([#5390](https://github.com/career-ops-hq/career-ops/issues/5390)) ([ca5e70b](https://github.com/career-ops-hq/career-ops/commit/ca5e70b9321daf4765f5143a4aa4d2d135f0d397))
* **web:** name the resolved profile path in agent prompts under CAREER_OPS_PROFILE ([#5588](https://github.com/career-ops-hq/career-ops/issues/5588)) ([ec35d1b](https://github.com/career-ops-hq/career-ops/commit/ec35d1b470e22d531a94cce33fa71d37612a470f))
* **web:** preserve failed status confirmations for human retry ([#5422](https://github.com/career-ops-hq/career-ops/issues/5422)) ([c48e595](https://github.com/career-ops-hq/career-ops/commit/c48e59536e4c325c8f5efa8bce9be7f7ce2d63d6))
* **web:** read a header-mapped tracker with fewer than eight columns ([#5635](https://github.com/career-ops-hq/career-ops/issues/5635)) ([1f9b281](https://github.com/career-ops-hq/career-ops/commit/1f9b281ea4346dee29dd0065869be2def6285a8a))
* **web:** read and write the profile CAREER_OPS_PROFILE names ([#5096](https://github.com/career-ops-hq/career-ops/issues/5096)) ([a7f3edf](https://github.com/career-ops-hq/career-ops/commit/a7f3edf3139f4bffd0ae6718e96ca811a4edc6fd))
* **web:** read only appended transcript bytes for the usage meter ([#5503](https://github.com/career-ops-hq/career-ops/issues/5503)) ([0b35a13](https://github.com/career-ops-hq/career-ops/commit/0b35a138fffa5335340070c2d13e0c8d1b804a2b))
* **web:** report a crashed pipeline writer instead of added:0 ([#5636](https://github.com/career-ops-hq/career-ops/issues/5636)) ([7ab2e8c](https://github.com/career-ops-hq/career-ops/commit/7ab2e8c66c3d89a9328982080e1f67103a73fafd))
* **web:** sample each Explore source instead of its alphabetical prefix ([#5465](https://github.com/career-ops-hq/career-ops/issues/5465)) ([34665f9](https://github.com/career-ops-hq/career-ops/commit/34665f9942dcf975bce51a9ca262ef12e15c18dc))
* **web:** show when the assistant's profile or scan-target write fails ([#5641](https://github.com/career-ops-hq/career-ops/issues/5641)) ([0bc362b](https://github.com/career-ops-hq/career-ops/commit/0bc362bb21a8a9532da7212d4f25268f68b14e28))
* **web:** show why a CV upload was refused instead of a generic error ([#5399](https://github.com/career-ops-hq/career-ops/issues/5399)) ([73dccb1](https://github.com/career-ops-hq/career-ops/commit/73dccb1bf791ca32545fd04eb5c3e1522ef28a7c)), closes [#5369](https://github.com/career-ops-hq/career-ops/issues/5369)
* **web:** stop reading account executive as an executive level ([#5155](https://github.com/career-ops-hq/career-ops/issues/5155)) ([6fb3b35](https://github.com/career-ops-hq/career-ops/commit/6fb3b35324c0600106b05d5c63c47ca7ad5c03f5))
* **web:** stop rewriting the stored job list on every streamed chunk ([#5501](https://github.com/career-ops-hq/career-ops/issues/5501)) ([ccb8d7e](https://github.com/career-ops-hq/career-ops/commit/ccb8d7ebd2cbc355be77ea6cc1027862a5fc567f))
* **web:** stop the analytics page parsing scan-history it never uses ([#5492](https://github.com/career-ops-hq/career-ops/issues/5492)) ([7fed20f](https://github.com/career-ops-hq/career-ops/commit/7fed20f7e8b3f81ece3a468851efe6bcdd3ceb3d))
* **web:** treat CAREER_OPS_PORTALS as the portals file in doctorState ([#5310](https://github.com/career-ops-hq/career-ops/issues/5310)) ([a1830c4](https://github.com/career-ops-hq/career-ops/commit/a1830c44583382581c4716b8ab970709e25fcc7e))
* **web:** turn off Next.js usage telemetry ([#5596](https://github.com/career-ops-hq/career-ops/issues/5596)) ([4251d7e](https://github.com/career-ops-hq/career-ops/commit/4251d7ee015e8a862d422792ac3c1b4509cb72b7))
* **web:** update next to 16.4.1 for GHSA-2464-fhr4-w9xw, GHSA-673q-mjm6-r5xr and GHSA-p3m5-59mp-jv5r ([#5771](https://github.com/career-ops-hq/career-ops/issues/5771)) ([0d244d8](https://github.com/career-ops-hq/career-ops/commit/0d244d85abd562ec12669f019264846b95c30b43))


### Performance Improvements

* **web:** send inbox postings only to the pipeline inbox tab ([#5221](https://github.com/career-ops-hq/career-ops/issues/5221)) ([602a3d5](https://github.com/career-ops-hq/career-ops/commit/602a3d525456c174b8628663041947c9a68c34c2))

## [0.15.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.14.0...web-v0.15.0) (2026-10-15)


### Features

* add Assessment lifecycle and follow-up status controls ([#4317](https://github.com/career-ops-hq/career-ops/issues/4317)) ([8cb0161](https://github.com/career-ops-hq/career-ops/commit/8cb0161f73d1e6012976bdf2ba79dee6b91f40d1))
* **followups:** let users turn off follow-ups ([#5164](https://github.com/career-ops-hq/career-ops/issues/5164)) ([0a388c8](https://github.com/career-ops-hq/career-ops/commit/0a388c87ab647140e10fe36a2db0c9ae3956ed97))
* **test-all:** run the inline sections alongside the discovered suites ([#5146](https://github.com/career-ops-hq/career-ops/issues/5146)) ([#5150](https://github.com/career-ops-hq/career-ops/issues/5150)) ([9a2f8d2](https://github.com/career-ops-hq/career-ops/commit/9a2f8d2c5e594cb99f19178adcfa87a4c6994daa))
* **upskill:** show the requirements behind your recent skips ([#5242](https://github.com/career-ops-hq/career-ops/issues/5242)) ([f541063](https://github.com/career-ops-hq/career-ops/commit/f54106321286e0af1331577c6858ed1c57d08065))
* **web:** add an interview prep pack to each report ([#5216](https://github.com/career-ops-hq/career-ops/issues/5216)) ([4c94be4](https://github.com/career-ops-hq/career-ops/commit/4c94be42e63815df71e72df6e0f46e02d8b9a8e0))
* **web:** add generated documents dashboard ([#4856](https://github.com/career-ops-hq/career-ops/issues/4856)) ([#4958](https://github.com/career-ops-hq/career-ops/issues/4958)) ([ca7d047](https://github.com/career-ops-hq/career-ops/commit/ca7d047448aa5bf5b8adffb158315c20e1b66d00))
* **web:** add the cv studio edit model and api for tailored cvs ([#5232](https://github.com/career-ops-hq/career-ops/issues/5232)) ([1fcd8d1](https://github.com/career-ops-hq/career-ops/commit/1fcd8d1586fa506610c3bc6cf3fa4d7f90afb2c6))
* **web:** ATS keyword coverage on the report view ([#4579](https://github.com/career-ops-hq/career-ops/issues/4579)) ([886b834](https://github.com/career-ops-hq/career-ops/commit/886b834a9989e449587cf1ae9ae2ab39e50cab1e))
* **web:** company evidence card on the report (and fix the data root it reads from) ([#4581](https://github.com/career-ops-hq/career-ops/issues/4581)) ([bcfdcdc](https://github.com/career-ops-hq/career-ops/commit/bcfdcdcb37691a921e5c4a3bebb66366d16d3a1e))
* **web:** compare two or three selected pipeline rows side by side ([#5223](https://github.com/career-ops-hq/career-ops/issues/5223)) ([d396b19](https://github.com/career-ops-hq/career-ops/commit/d396b1961c79eb5f59e002fa97abad77b2f3a716))
* **web:** draft a cover letter from the report page ([#5258](https://github.com/career-ops-hq/career-ops/issues/5258)) ([49e14d4](https://github.com/career-ops-hq/career-ops/commit/49e14d4315c0af88b39241687c03a72ff050ea96))
* **web:** expand Analytics into progress and search stats ([#4310](https://github.com/career-ops-hq/career-ops/issues/4310)) ([6e0cd23](https://github.com/career-ops-hq/career-ops/commit/6e0cd23ac6b27faf22e39c16705e1da58316892e))
* **web:** fill modes/_profile.md from the assistant, confirm-gated, with a live onboarding panel ([#4256](https://github.com/career-ops-hq/career-ops/issues/4256)) ([93d1853](https://github.com/career-ops-hq/career-ops/commit/93d1853a971f84465efa00d9b1c83456b35b9d96))
* **web:** give each today card the evaluator's call and reason ([#5215](https://github.com/career-ops-hq/career-ops/issues/5215)) ([4ef7ade](https://github.com/career-ops-hq/career-ops/commit/4ef7adea15392876eea6eda2d5e3f855ba5692ce))
* **web:** list watched companies on the portals page before a health check ([#5220](https://github.com/career-ops-hq/career-ops/issues/5220)) ([b4864ee](https://github.com/career-ops-hq/career-ops/commit/b4864ee4fd5adc15559ca12cebf473e8dfbec82d))
* **web:** rank today's decisions by score with an apply next link ([#5235](https://github.com/career-ops-hq/career-ops/issues/5235)) ([9296142](https://github.com/career-ops-hq/career-ops/commit/92961425af10ab47c55e17a55e4c7113813176f0))
* **web:** recurring skill gaps on the CV page ([#4583](https://github.com/career-ops-hq/career-ops/issues/4583)) ([85fdac2](https://github.com/career-ops-hq/career-ops/commit/85fdac23d93ecb9e2c0246e03ffec5d0a52aeba3))
* **web:** set one status on several tracker rows from the pipeline table ([#5187](https://github.com/career-ops-hq/career-ops/issues/5187)) ([d319b4a](https://github.com/career-ops-hq/career-ops/commit/d319b4a5eeb1c711c64e3a5d85ab108dd1049e7c))
* **web:** show the posting url in the tracker view ([#5130](https://github.com/career-ops-hq/career-ops/issues/5130)) ([d79024c](https://github.com/career-ops-hq/career-ops/commit/d79024c32d7004c88db68d64da52047a3bfca960))


### Bug Fixes

* **analytics:** count only in-flight rows as active applications ([#5186](https://github.com/career-ops-hq/career-ops/issues/5186)) ([ed10c7a](https://github.com/career-ops-hq/career-ops/commit/ed10c7aaa391d8a1784830904515541b50b9d095))
* **scheduler:** preserve the original recurrence anchor ([#5006](https://github.com/career-ops-hq/career-ops/issues/5006)) ([1884acf](https://github.com/career-ops-hq/career-ops/commit/1884acff0162755a2c8d0c69b9f5455f56f04463))
* **test-harness:** link the dependency tree a worktree inherits, in both suites ([#5055](https://github.com/career-ops-hq/career-ops/issues/5055)) ([b528fe5](https://github.com/career-ops-hq/career-ops/commit/b528fe59fc139769d22f537b2dd25012d263ad76))
* **test-harness:** run the suite against a scratch data root and guard the real one ([#5137](https://github.com/career-ops-hq/career-ops/issues/5137)) ([2bebe32](https://github.com/career-ops-hq/career-ops/commit/2bebe32826d6f504652fb473c22e4df7124972a3))
* **web/scheduled:** a lock whose stat fails is not stale ([#5013](https://github.com/career-ops-hq/career-ops/issues/5013)) ([7f30002](https://github.com/career-ops-hq/career-ops/commit/7f300029b4bdcf798a500d953f0114610c600675))
* **web/scheduled:** retry Windows EPERM/EACCES on the lock mkdir instead of crashing ([#4917](https://github.com/career-ops-hq/career-ops/issues/4917)) ([291d53b](https://github.com/career-ops-hq/career-ops/commit/291d53babf306bd8440076447211b8578ecbccef))
* **web:** answer 400, not 500, when a JSON body is not an object ([#5188](https://github.com/career-ops-hq/career-ops/issues/5188)) ([9abcad3](https://github.com/career-ops-hq/career-ops/commit/9abcad356f5bc1e916ab355b39e5032b91bc78a9))
* **web:** attach the tailored cv to localized resume upload fields ([#5162](https://github.com/career-ops-hq/career-ops/issues/5162)) ([e632866](https://github.com/career-ops-hq/career-ops/commit/e632866aacef4ad89198f424663605a45760498d))
* **web:** deny Write/Bash when evaluating untrusted JDs ([#3629](https://github.com/career-ops-hq/career-ops/issues/3629)) ([a98717e](https://github.com/career-ops-hq/career-ops/commit/a98717ebaa75ace696db58cc7e77e94f9c8c856a))
* **web:** keep Assistant keyboard focus through open, send and close ([#5123](https://github.com/career-ops-hq/career-ops/issues/5123)) ([b5b136b](https://github.com/career-ops-hq/career-ops/commit/b5b136b01a9bbefcc9d8a169147f4c7109ae9bb3))
* **web:** keep colon location and pay cells in the inbox ([#5120](https://github.com/career-ops-hq/career-ops/issues/5120)) ([e6ed41e](https://github.com/career-ops-hq/career-ops/commit/e6ed41e8e6d052538fabf442f4d88095fbf86fe1))
* **web:** keep Discover running when the URL updates ([#3628](https://github.com/career-ops-hq/career-ops/issues/3628)) ([c78e14c](https://github.com/career-ops-hq/career-ops/commit/c78e14cdfd52f18a92e4a67694efab7ddef59385))
* **web:** keep failed inbox undo actions retryable ([#5050](https://github.com/career-ops-hq/career-ops/issues/5050)) ([63ec2fc](https://github.com/career-ops-hq/career-ops/commit/63ec2fcacc4becf883adce3eebee7409228db93a))
* **web:** keep places like Idaho Falls in the location breakdown ([#5153](https://github.com/career-ops-hq/career-ops/issues/5153)) ([cf26d04](https://github.com/career-ops-hq/career-ops/commit/cf26d04dd6ce7714566bee00dc418449a2e86af7))
* **web:** label application review fields and confirmation hints ([#4996](https://github.com/career-ops-hq/career-ops/issues/4996)) ([cdcd8c4](https://github.com/career-ops-hq/career-ops/commit/cdcd8c42c318cf8ea234dc98b507a3024877b8fc))
* **web:** label padded application numbers in assistant actions ([#5157](https://github.com/career-ops-hq/career-ops/issues/5157)) ([09f1399](https://github.com/career-ops-hq/career-ops/commit/09f139916433a474e3aaa4b3ce3b928d26b8f8b7))
* **web:** link an unscored inbox row to its posting ([#5122](https://github.com/career-ops-hq/career-ops/issues/5122)) ([662ca5c](https://github.com/career-ops-hq/career-ops/commit/662ca5cf649f22e20fc7004877e87c1ca66159ca))
* **web:** match admin as a word when bucketing archetypes ([#5154](https://github.com/career-ops-hq/career-ops/issues/5154)) ([9174770](https://github.com/career-ops-hq/career-ops/commit/917477029a0e134946190bcfdc4abefd68a268d1))
* **web:** name every explore filter field for screen readers ([#5222](https://github.com/career-ops-hq/career-ops/issues/5222)) ([523a205](https://github.com/career-ops-hq/career-ops/commit/523a205460ed1981a92955a6dfe2323e2a309b52))
* **web:** never inherit a stale console on Windows, and stop the doctor reporting a failed probe as all set up ([#4253](https://github.com/career-ops-hq/career-ops/issues/4253)) ([4e590f2](https://github.com/career-ops-hq/career-ops/commit/4e590f29bb7cec86885803a7bcd18287bd16fe8d)), closes [#3809](https://github.com/career-ops-hq/career-ops/issues/3809)
* **web:** open the inbox score on the saved report ([#2968](https://github.com/career-ops-hq/career-ops/issues/2968)) ([6a45392](https://github.com/career-ops-hq/career-ops/commit/6a45392563755fbd22244e1048afb12df82e0587))
* **web:** persist Today snoozes and confirm status writes ([#4106](https://github.com/career-ops-hq/career-ops/issues/4106)) ([a0bb5f0](https://github.com/career-ops-hq/career-ops/commit/a0bb5f03d5c29f1cf6eb2221cccf38552bbb0792))
* **web:** point an empty inbox at the roles already tracked ([#5171](https://github.com/career-ops-hq/career-ops/issues/5171)) ([4d1d57a](https://github.com/career-ops-hq/career-ops/commit/4d1d57a91e7e2bb464b16d38ac59b3c4a53a9b78))
* **web:** preserve company evidence scope and source certainty ([#5007](https://github.com/career-ops-hq/career-ops/issues/5007)) ([33c927c](https://github.com/career-ops-hq/career-ops/commit/33c927ca63fb4aea1e3f924444a74f0e3c3bc244))
* **web:** preserve context and focus for assistant confirmations ([#5017](https://github.com/career-ops-hq/career-ops/issues/5017)) ([d0a9bb5](https://github.com/career-ops-hq/career-ops/commit/d0a9bb5303348f1ab742ec09d7ea3588ed094f5b))
* **web:** preserve Pipeline filters when returning from a report ([#5049](https://github.com/career-ops-hq/career-ops/issues/5049)) ([4468aac](https://github.com/career-ops-hq/career-ops/commit/4468aacdfa1b49bc8be8a1a6df2ff31a38686b5a))
* **web:** preserve report identity when generating tailored PDFs ([#4104](https://github.com/career-ops-hq/career-ops/issues/4104)) ([a8b3340](https://github.com/career-ops-hq/career-ops/commit/a8b334080677580e813317172080d00d4c56ffbd))
* **web:** preview table-only report sections as fields, not separator residue ([#5218](https://github.com/career-ops-hq/career-ops/issues/5218)) ([5fe9b88](https://github.com/career-ops-hq/career-ops/commit/5fe9b886add73bd4ed9f17a74fbee1eb3fbb9555))
* **web:** recover interrupted application fills without losing answers ([#4109](https://github.com/career-ops-hq/career-ops/issues/4109)) ([2810471](https://github.com/career-ops-hq/career-ops/commit/281047155e8d5932bf24122be3f189776bbc8119))
* **web:** refuse submit buttons labeled in every shipped locale ([#5158](https://github.com/career-ops-hq/career-ops/issues/5158)) ([56867bd](https://github.com/career-ops-hq/career-ops/commit/56867bd59c0739e83898160612319f15a5f493ea))
* **web:** reject private URLs in Apply session ([#3627](https://github.com/career-ops-hq/career-ops/issues/3627)) ([3444fdd](https://github.com/career-ops-hq/career-ops/commit/3444fddf20307e7f7ef15c42493871594a12c719))
* **web:** say where cli evaluations go on the workers page ([#5172](https://github.com/career-ops-hq/career-ops/issues/5172)) ([6bf0667](https://github.com/career-ops-hq/career-ops/commit/6bf06676810013b89d7f291e162dac8defdd3dab))
* **web:** serve cv and cover pdfs whose filenames are not ascii ([#5163](https://github.com/career-ops-hq/career-ops/issues/5163)) ([6b55711](https://github.com/career-ops-hq/career-ops/commit/6b557110c762a38e137b02ae2957de54ed89dd5b))
* **web:** show inbox rows that are only a URL ([#3626](https://github.com/career-ops-hq/career-ops/issues/3626)) ([87ecfa2](https://github.com/career-ops-hq/career-ops/commit/87ecfa248deec495e7effc4ef6c283424aed3f96))
* **web:** show no success rate when no scan has run ([#5121](https://github.com/career-ops-hq/career-ops/issues/5121)) ([0756f03](https://github.com/career-ops-hq/career-ops/commit/0756f0317b443ddf6bfd5d37c64a6524de763fc4))
* **web:** show the "report left on disk" notice when deleting a tracker row ([#5067](https://github.com/career-ops-hq/career-ops/issues/5067)) ([ae9fdeb](https://github.com/career-ops-hq/career-ops/commit/ae9fdeb26f6dc05207b828f61542d6659a17bd4f))
* **web:** show the verdict reason without raw markdown markers ([#5169](https://github.com/career-ops-hq/career-ops/issues/5169)) ([ffebb75](https://github.com/career-ops-hq/career-ops/commit/ffebb7577839dc9ddd2856f130005f9be51ee523))
* **web:** show upcoming follow-ups on the follow-ups page ([#5129](https://github.com/career-ops-hq/career-ops/issues/5129)) ([685221f](https://github.com/career-ops-hq/career-ops/commit/685221faf953e1160f9d56cc5032f1732a0a57fc))
* **web:** show why a tailored cv was not generated next to the button ([#5240](https://github.com/career-ops-hq/career-ops/issues/5240)) ([8680fb7](https://github.com/career-ops-hq/career-ops/commit/8680fb7bc733beee98641a81f196272f01351fef))
* **web:** start each agent message on a new line so the cv envelope parses ([#5239](https://github.com/career-ops-hq/career-ops/issues/5239)) ([cc56d48](https://github.com/career-ops-hq/career-ops/commit/cc56d48faf282da8126982db005f0aeb91d7bded))
* **web:** stop calling a flagged posting recommended in the verdict card ([#5219](https://github.com/career-ops-hq/career-ops/issues/5219)) ([849a8b5](https://github.com/career-ops-hq/career-ops/commit/849a8b528f1c6c6aca457486ba6fe4677939b37f))
* **web:** stop the apply fill clicking a combobox option that only contains the answer ([#5160](https://github.com/career-ops-hq/career-ops/issues/5160)) ([b05b700](https://github.com/career-ops-hq/career-ops/commit/b05b7002cc7efc55513f0e3c42d243b310aa5d42))
* **web:** stop the sankey screen-reader table widening analytics on phones ([#5217](https://github.com/career-ops-hq/career-ops/issues/5217)) ([6899c17](https://github.com/career-ops-hq/career-ops/commit/6899c17f483b790826b260bfc75901961bc112cb))
* **web:** update source-map-js to 1.2.2 ([#5009](https://github.com/career-ops-hq/career-ops/issues/5009)) ([012c782](https://github.com/career-ops-hq/career-ops/commit/012c782b3bad67a1bbc963ba0afe085b3c93da46))

## [0.14.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.13.0...web-v0.14.0) (2026-10-10)


### Features

* **cv-templates:** add atsLint, with the ATS rules as data in templates/ats-rules.yml ([#3900](https://github.com/career-ops-hq/career-ops/issues/3900)) ([6f1a74e](https://github.com/career-ops-hq/career-ops/commit/6f1a74e8e37119f01a68a397187025e7dacc804a))
* **i18n:** support language.modes_dir as a list of declared markets ([#3798](https://github.com/career-ops-hq/career-ops/issues/3798)) ([d31a138](https://github.com/career-ops-hq/career-ops/commit/d31a138e8b3dc1971a43e15931623112c8a83246))
* **templates:** let a template pack declare the sections it owns ([#3852](https://github.com/career-ops-hq/career-ops/issues/3852)) ([#3916](https://github.com/career-ops-hq/career-ops/issues/3916)) ([261d3c5](https://github.com/career-ops-hq/career-ops/commit/261d3c53bd836c14016cb93b6092180bca13f686))
* **web:** add local scheduled scans ([#2628](https://github.com/career-ops-hq/career-ops/issues/2628)) ([85b67f5](https://github.com/career-ops-hq/career-ops/commit/85b67f527c14ebd08c8aa00bedeff28182499978))
* **web:** add route-aware loading feedback ([#4338](https://github.com/career-ops-hq/career-ops/issues/4338)) ([e049608](https://github.com/career-ops-hq/career-ops/commit/e04960897029429c2dd23cc0a3bd3a8996d26ef1))
* **web:** Analytics progress + insights views, read from the core ([#4576](https://github.com/career-ops-hq/career-ops/issues/4576)) ([2d38488](https://github.com/career-ops-hq/career-ops/commit/2d38488012c172a1fbbb2d025d7b51eed8a3bbcb))
* **web:** edit application status inline in Pipeline ([#4701](https://github.com/career-ops-hq/career-ops/issues/4701)) ([b89ef7e](https://github.com/career-ops-hq/career-ops/commit/b89ef7e27ca7ccf8380c8a8571dbd8732b26b845))
* **web:** keep context during loading transitions ([#4473](https://github.com/career-ops-hq/career-ops/issues/4473)) ([e691fa6](https://github.com/career-ops-hq/career-ops/commit/e691fa68693abbed25eb301532c0294408e5edb9))
* **web:** preserve assistant conversations and earlier context ([#4495](https://github.com/career-ops-hq/career-ops/issues/4495)) ([f9e9139](https://github.com/career-ops-hq/career-ops/commit/f9e91394657a229b351df7ff451f6b6d59b08967))
* **web:** surface post-interview silence on the Follow-ups page ([#4586](https://github.com/career-ops-hq/career-ops/issues/4586)) ([9f0b533](https://github.com/career-ops-hq/career-ops/commit/9f0b5333fd6b2bf44a851814fe85b18c0c0b4a5e))


### Bug Fixes

* **funnel:** retain replies and historical stages across surfaces ([#4374](https://github.com/career-ops-hq/career-ops/issues/4374)) ([ead56e8](https://github.com/career-ops-hq/career-ops/commit/ead56e8c158ea8353636f85600062b0b1102cdb4))
* **liveness:** record the expired verdict so a dead posting stops resurfacing ([#3905](https://github.com/career-ops-hq/career-ops/issues/3905)) ([1a68591](https://github.com/career-ops-hq/career-ops/commit/1a6859146193413307c496895a408fc620779b19))
* **pipeline:** break sort ties on the row number, so newest-first reorders a date ([#4333](https://github.com/career-ops-hq/career-ops/issues/4333)) ([c4f2c3f](https://github.com/career-ops-hq/career-ops/commit/c4f2c3fcbd22979143a0e6115bd2718a820ac41b))
* **web/apply:** never hand the planner a ref to a submit control, and guard every action by element facts ([#3834](https://github.com/career-ops-hq/career-ops/issues/3834)) ([a6637dd](https://github.com/career-ops-hq/career-ops/commit/a6637ddf9a8025118187ac85c5af425fd80a6b55))
* **web:** bind the dashboard to loopback by default ([#3716](https://github.com/career-ops-hq/career-ops/issues/3716)) ([7062ed5](https://github.com/career-ops-hq/career-ops/commit/7062ed507ba07d3c876dc07f759897be8a4d82ea))
* **web:** confirm paid assistant fan-out with cost estimates ([#4746](https://github.com/career-ops-hq/career-ops/issues/4746)) ([b3b62b4](https://github.com/career-ops-hq/career-ops/commit/b3b62b4cdce4e982697547f1f3e961a33b0843a3))
* **web:** count cached input in usage meter ([#4744](https://github.com/career-ops-hq/career-ops/issues/4744)) ([088d0dd](https://github.com/career-ops-hq/career-ops/commit/088d0ddd1c90a07eb9df650dec7f7fec2f079e65))
* **web:** fall back from a stale saved cliId on every AI route, not just Run ([#4638](https://github.com/career-ops-hq/career-ops/issues/4638)) ([431f593](https://github.com/career-ops-hq/career-ops/commit/431f5933bcb14d178cdff47cc6faa2bcc600407b))
* **web:** pre-fill apply answers from the CV attached to the same form ([#4404](https://github.com/career-ops-hq/career-ops/issues/4404)) ([414ff23](https://github.com/career-ops-hq/career-ops/commit/414ff238679a186e74bcd3b0415f3fb4e49dce38))
* **web:** read the whole of modes/_profile.md, not just the managed block ([#4008](https://github.com/career-ops-hq/career-ops/issues/4008)) ([f4c52d1](https://github.com/career-ops-hq/career-ops/commit/f4c52d19a29c805ca7ad2e1f4ce767e6c70b8708))
* **web:** require confirmed worker stream completion ([#4107](https://github.com/career-ops-hq/career-ops/issues/4107)) ([7860d2f](https://github.com/career-ops-hq/career-ops/commit/7860d2f146769a730e185cbda808020d18d6723b))
* **web:** update vulnerable dependencies ([#4670](https://github.com/career-ops-hq/career-ops/issues/4670)) ([077ff80](https://github.com/career-ops-hq/career-ops/commit/077ff80bd0391db2df74dd57ee78002a580bc859))
* **web:** validate profile updates before writing ([#4500](https://github.com/career-ops-hq/career-ops/issues/4500)) ([b208464](https://github.com/career-ops-hq/career-ops/commit/b2084646acdc2bc34ad48ed8b7292d48c3aa3561))

## [0.13.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.12.0...web-v0.13.0) (2026-10-01)


### Features

* add Hermes Agent headless CLI support ([#4623](https://github.com/career-ops-hq/career-ops/issues/4623)) ([a6b867a](https://github.com/career-ops-hq/career-ops/commit/a6b867adbc634cb61cc103ac8af350932878baf3))
* **cli:** register Pi as a supported CLI host ([#4157](https://github.com/career-ops-hq/career-ops/issues/4157)) ([#4157](https://github.com/career-ops-hq/career-ops/issues/4157)) ([74c5d17](https://github.com/career-ops-hq/career-ops/commit/74c5d178a631540a9966122fef29db02b28918dc))
* **explorer:** free banded title-vs-profile fit hint on discovery cards ([#3261](https://github.com/career-ops-hq/career-ops/issues/3261)) ([b080539](https://github.com/career-ops-hq/career-ops/commit/b0805395cc8d462bc9a6a36c0b2ea8921c522e50))
* **ui:** stream matched job cards into results during scan ([#4200](https://github.com/career-ops-hq/career-ops/issues/4200)) ([78e13ca](https://github.com/career-ops-hq/career-ops/commit/78e13ca707a567d2d6b2dc5df5c65828104ee20a))
* **web:** add city or location filter to Explore ([#4397](https://github.com/career-ops-hq/career-ops/issues/4397)) ([9a8667b](https://github.com/career-ops-hq/career-ops/commit/9a8667b39cb7c632e8b55dd62c836c8427e92069))
* **web:** add pipeline Sankey on Analytics ([#3373](https://github.com/career-ops-hq/career-ops/issues/3373)) ([508abb3](https://github.com/career-ops-hq/career-ops/commit/508abb3b46c421ce00eff6f136a181b4df369ff1))
* **web:** add shared theme provider and polish light-mode UX ([#4313](https://github.com/career-ops-hq/career-ops/issues/4313)) ([27a89b7](https://github.com/career-ops-hq/career-ops/commit/27a89b71af5c981e2ff7d05d085c14a3c8fe5270))
* **web:** make the evaluated-role report a decision, not a dump ([#4210](https://github.com/career-ops-hq/career-ops/issues/4210)) ([3ebcaf6](https://github.com/career-ops-hq/career-ops/commit/3ebcaf661c6f20d432d4a02fe7c35df14d64cff2))
* **web:** show tracker number in Pipeline ([#3477](https://github.com/career-ops-hq/career-ops/issues/3477)) ([bf2a764](https://github.com/career-ops-hq/career-ops/commit/bf2a764bb07acd30f6b8b372e6bbf659901c1ea6))


### Bug Fixes

* **apply:** the code-fence strip reached inside JSON string values ([#3302](https://github.com/career-ops-hq/career-ops/issues/3302)) ([c8e1777](https://github.com/career-ops-hq/career-ops/commit/c8e1777d087b2e7c5be729d6712c493e48540159))
* **deps:** update npm dependencies ([#3541](https://github.com/career-ops-hq/career-ops/issues/3541)) ([f067b13](https://github.com/career-ops-hq/career-ops/commit/f067b135716c7cc528c71720aac33554048114f6))
* **generate-pdf:** key the PDF manifest on report number and artifact kind ([#3959](https://github.com/career-ops-hq/career-ops/issues/3959)) ([10e789a](https://github.com/career-ops-hq/career-ops/commit/10e789a0363eba9f1aa73f8a1962e84e219aeb8d))
* **paths:** resolve user-layer files via the data root in batch-tailor, cv-templates and openrouter-runner ([#4570](https://github.com/career-ops-hq/career-ops/issues/4570)) ([cda5b0a](https://github.com/career-ops-hq/career-ops/commit/cda5b0aa75ed601307f90e4810d26dcf20758259))
* **tracker:** recognize localized headers across Node, web, and Go ([#3931](https://github.com/career-ops-hq/career-ops/issues/3931)) ([a827945](https://github.com/career-ops-hq/career-ops/commit/a827945b4a957976969b0a585019634f448ca44e))
* **web:** date run-route reports, tracker rows and PDFs with the local day ([#4615](https://github.com/career-ops-hq/career-ops/issues/4615)) ([ca4be23](https://github.com/career-ops-hq/career-ops/commit/ca4be231b124d43aaa8ce76c3e8cfff6272255b6))
* **web:** keep Explore results from sources that finished when another times out ([#4431](https://github.com/career-ops-hq/career-ops/issues/4431)) ([52d5ee5](https://github.com/career-ops-hq/career-ops/commit/52d5ee5342bfa110826dbedca8578561530bd3b3))
* **web:** launch npm CLIs on Windows ([#2626](https://github.com/career-ops-hq/career-ops/issues/2626)) ([71d31f5](https://github.com/career-ops-hq/career-ops/commit/71d31f5c728fdc175fdd2e23972cfe29700b2b6c))
* **web:** persist inbox Skip to pipeline.md ([#3632](https://github.com/career-ops-hq/career-ops/issues/3632)) ([fdaec05](https://github.com/career-ops-hq/career-ops/commit/fdaec0557fa5c79cbdac4b8f4cb13b9d5499e88b))
* **web:** preserve profiles with invalid YAML root shapes ([#4108](https://github.com/career-ops-hq/career-ops/issues/4108)) ([5e79805](https://github.com/career-ops-hq/career-ops/commit/5e79805be0134b000612771c26e7dbddd6ed981b))
* **web:** readInbox returns an empty inbox on a CRLF data/pipeline.md ([#3566](https://github.com/career-ops-hq/career-ops/issues/3566)) ([e0cad2e](https://github.com/career-ops-hq/career-ops/commit/e0cad2e0077da2e6e85fc6df0f03e7ff21243275))
* **web:** regenerate the lockfile for next 16.3.4 ([#4477](https://github.com/career-ops-hq/career-ops/issues/4477)) ([71554e8](https://github.com/career-ops-hq/career-ops/commit/71554e882d9f101b47f92c704a2613088e05a400))
* **web:** reject malformed follow-up IDs ([#3482](https://github.com/career-ops-hq/career-ops/issues/3482)) ([9fc269b](https://github.com/career-ops-hq/career-ops/commit/9fc269b24404409caaafc27a06eeb53988738e1a))
* **web:** resolve engine scripts from the checkout, not the data root ([#4518](https://github.com/career-ops-hq/career-ops/issues/4518)) ([ddb330a](https://github.com/career-ops-hq/career-ops/commit/ddb330a7be6c0b230f6f0f5d7f5bfee6f63a80b8))
* **web:** resolve the CV template from cv.template on dashboard runs ([#4035](https://github.com/career-ops-hq/career-ops/issues/4035)) ([5076dc0](https://github.com/career-ops-hq/career-ops/commit/5076dc0547bd81fbc12b1724e38a950084dfdcad))
* **web:** retain tracker guard until canceled worker closes ([#4113](https://github.com/career-ops-hq/career-ops/issues/4113)) ([026ef23](https://github.com/career-ops-hq/career-ops/commit/026ef2350b2d6b580ba258db5a4cb340359ea171))
* **web:** stop /api/apply/drive closing its stream twice on success ([#4039](https://github.com/career-ops-hq/career-ops/issues/4039)) ([dd34e28](https://github.com/career-ops-hq/career-ops/commit/dd34e28710265c78a91466617167e47dcb924999)), closes [#3966](https://github.com/career-ops-hq/career-ops/issues/3966)
* **web:** stop replacement when backups fail ([#4499](https://github.com/career-ops-hq/career-ops/issues/4499)) ([54cef96](https://github.com/career-ops-hq/career-ops/commit/54cef96c6b6472e545f49d7e96ae3b4a6967db0c))
* **web:** sync package-lock.json with next@16.3.4 so npm ci works again ([#4481](https://github.com/career-ops-hq/career-ops/issues/4481)) ([6326eb5](https://github.com/career-ops-hq/career-ops/commit/6326eb5d3804e8cb20d28acd5701a4e603a301f9))
* **web:** the logo resolver deletes accented letters to guess a domain, and caches the miss forever ([#3318](https://github.com/career-ops-hq/career-ops/issues/3318)) ([#3319](https://github.com/career-ops-hq/career-ops/issues/3319)) ([36e5056](https://github.com/career-ops-hq/career-ops/commit/36e5056004703e3d89a4b82600eadb6d36e0016d))
* **web:** the web tracker reader drops the Apply Link and Follow-up columns ([#3603](https://github.com/career-ops-hq/career-ops/issues/3603)) ([4be56a3](https://github.com/career-ops-hq/career-ops/commit/4be56a388dc53990015a17786c49453ac8d50b0f))
* **web:** validate the saved cliId against what is installed before a run ([#4019](https://github.com/career-ops-hq/career-ops/issues/4019)) ([00e2507](https://github.com/career-ops-hq/career-ops/commit/00e2507055e5a458b56d6e9956b30d8147b8b17d))


### Performance Improvements

* **web:** reuse home data reads and reduce queue payload ([#4105](https://github.com/career-ops-hq/career-ops/issues/4105)) ([6a14576](https://github.com/career-ops-hq/career-ops/commit/6a14576ee1cf06f66a0d1b8b2b4ab5df827a891b))

## [0.12.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.11.0...web-v0.12.0) (2026-09-24)


### Features

* **web:** resizable assistant panel and a composer that grows with its content ([#4258](https://github.com/career-ops-hq/career-ops/issues/4258)) ([8be08ce](https://github.com/career-ops-hq/career-ops/commit/8be08ce362d45556b12bb659fd66360cd409ebb3))


### Bug Fixes

* run the web test suite on the minimum supported Node ([#4065](https://github.com/career-ops-hq/career-ops/issues/4065)) ([533a4a8](https://github.com/career-ops-hq/career-ops/commit/533a4a8dc0802fffc5a87afb3d380776bde6da14))
* **web/explore:** honest, configurable scan timeout with partial results ([#4191](https://github.com/career-ops-hq/career-ops/issues/4191)) ([220ecd8](https://github.com/career-ops-hq/career-ops/commit/220ecd876bcb49152068ecc098f55e5be0f8b542))
* **web:** a failed atomic write leaves a full copy of cv.md behind, unignored ([#3245](https://github.com/career-ops-hq/career-ops/issues/3245)) ([#3246](https://github.com/career-ops-hq/career-ops/issues/3246)) ([2d37f77](https://github.com/career-ops-hq/career-ops/commit/2d37f77fb6b29db1c43970e39df5f5f918ddc7e6))
* **web:** add vertical padding to pipeline facet chips ([#4038](https://github.com/career-ops-hq/career-ops/issues/4038)) ([b6bc5ff](https://github.com/career-ops-hq/career-ops/commit/b6bc5ffb92e847e43b91042d4b828c99ce5960a2))
* **web:** let report tables use the screen on large displays ([e571f2c](https://github.com/career-ops-hq/career-ops/commit/e571f2cb9de3f8952863e5c51adc437a09b83fef))
* **web:** make CLI choices fully clickable ([b4be24f](https://github.com/career-ops-hq/career-ops/commit/b4be24f2b9e476888dedb5ee85d29df68baf53df))
* **web:** make CLI choices fully clickable ([977bb11](https://github.com/career-ops-hq/career-ops/commit/977bb1144fec223f98b66984a9dfeb508d73f08f))
* **web:** persist the default CLI at any installed count, not only a sole one ([#4151](https://github.com/career-ops-hq/career-ops/issues/4151)) ([ecbe651](https://github.com/career-ops-hq/career-ops/commit/ecbe651320d5da9a97ea29a0ee7e39cbd14207ed))
* **web:** pluralize the Analytics evaluation count ([#3161](https://github.com/career-ops-hq/career-ops/issues/3161)) ([7c91c6d](https://github.com/career-ops-hq/career-ops/commit/7c91c6d9682c0441b8fdd1c0a6ce983524be02fd))
* **web:** resolve the data root exactly as the core does ([#4064](https://github.com/career-ops-hq/career-ops/issues/4064)) ([1704575](https://github.com/career-ops-hq/career-ops/commit/17045758851f7c7294e23669f4e6c8d34edf1712))
* **web:** surface a successful render's warnings instead of dropping them ([#3995](https://github.com/career-ops-hq/career-ops/issues/3995)) ([89ec0ec](https://github.com/career-ops-hq/career-ops/commit/89ec0ecf49052650cb9d3e53d3dae98ee0cba444))

## [0.11.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.10.0...web-v0.11.0) (2026-09-16)


### Features

* **web:** opt-in origin allowlist for the local dashboard API ([#3597](https://github.com/career-ops-hq/career-ops/issues/3597)) ([0754973](https://github.com/career-ops-hq/career-ops/commit/075497329a55d7c1e5184cfffb21fd0efeaf13ba))


### Bug Fixes

* **tracker:** resolve addition columns by name so score and status cannot transpose ([00b0296](https://github.com/career-ops-hq/career-ops/commit/00b0296c6071eb955f38404e60a10ceaccad45b5))
* **url-key:** preserve existing fragment comparison params ([02e632e](https://github.com/career-ops-hq/career-ops/commit/02e632e634280ef7224ec268279adbbe9f0650ce))
* **url-key:** preserve hash-route posting identity ([52f314c](https://github.com/career-ops-hq/career-ops/commit/52f314cd268bd0b2de56b71ba236ce288138dac0))
* **url-key:** preserve hash-route posting identity ([965fff3](https://github.com/career-ops-hq/career-ops/commit/965fff30149eff1da2f6b1a937ca3738260b9a2e))
* **web:** detect a real tailored CV/cover on disk, not just the tracker flag ([0fb2080](https://github.com/career-ops-hq/career-ops/commit/0fb2080db1a5c90b3655bff7fdf74593026adf04))
* **web:** don't let a failed fetch become a scored report ([#3826](https://github.com/career-ops-hq/career-ops/issues/3826)) ([10ede60](https://github.com/career-ops-hq/career-ops/commit/10ede60522f1abd71dfd8c93266f9176180213ac))
* **web:** fence agent CLIs at the spawn boundary ([1d2cb1e](https://github.com/career-ops-hq/career-ops/commit/1d2cb1e125ea3034ff01b464e9a5e2628c0e315f))
* **web:** give grok a parser, and make the token fold per-CLI ([#2689](https://github.com/career-ops-hq/career-ops/issues/2689)) ([c7549fb](https://github.com/career-ops-hq/career-ops/commit/c7549fb3593f9ee456d7118beb80b0ee6e76747c))
* **web:** identify the verdict block by its heading, not by the letter ([#3502](https://github.com/career-ops-hq/career-ops/issues/3502)) ([0ef1bfb](https://github.com/career-ops-hq/career-ops/commit/0ef1bfbe2385551af415e05858900710d0aadd23))
* **web:** parseCliJson misses set-status.mjs's pretty-printed success ([#3602](https://github.com/career-ops-hq/career-ops/issues/3602)) ([848ca44](https://github.com/career-ops-hq/career-ops/commit/848ca440fb2d243ae08205ab3d0bc12903a36c65))
* **web:** resolve the tailored cover for THIS application, not the company's newest ([8fc2bb4](https://github.com/career-ops-hq/career-ops/commit/8fc2bb41db2aad7bf50902ad8a26e726c9637eec))

## [0.10.0](https://github.com/career-ops-hq/career-ops/compare/web-v0.9.0...web-v0.10.0) (2026-09-03)


### Features

* **oferta:** add evidence-tiered requirement importance to Block B ([#3596](https://github.com/career-ops-hq/career-ops/issues/3596)) ([14710e2](https://github.com/career-ops-hq/career-ops/commit/14710e29a6a801ea3ae52bb3f15756dc9ada7d29))
* **providers:** add Feishu Jobs and MokaHR scanner providers ([#3491](https://github.com/career-ops-hq/career-ops/issues/3491)) ([1696bec](https://github.com/career-ops-hq/career-ops/commit/1696bec4d021768e7359f9aad6b329cba883da20))


### Bug Fixes

* **web,dashboard:** point two user-facing references at the repository's new home ([6c0e68d](https://github.com/career-ops-hq/career-ops/commit/6c0e68d472d4ee1e0082fd861c133778f262ecfe))
* **web:** a company with no usable slug must not match every tailored CV ([#3214](https://github.com/career-ops-hq/career-ops/issues/3214)) ([880c58b](https://github.com/career-ops-hq/career-ops/commit/880c58b999033b7f38439f20246943e9342e7fdf))
* **web:** enable apply from the generated pdf index ([ac761fa](https://github.com/career-ops-hq/career-ops/commit/ac761fa612fc943b1ef9458f704fefd653954955))
* **web:** find Grok in its default install dirs, not only on PATH ([77657dc](https://github.com/career-ops-hq/career-ops/commit/77657dcd0bcb7c2e9a9950148d337d160aa5b459))
* **web:** order the Today action queue before truncating it ([3a067ee](https://github.com/career-ops-hq/career-ops/commit/3a067ee580b7982cf5dd6edf7895112e4e99600b))
* **web:** preserve a malformed portals.yml instead of overwriting it with the example ([07ed4f3](https://github.com/career-ops-hq/career-ops/commit/07ed4f31295bee9d03ce1ab61d6d59c835431ff7))
* **web:** rank "Awaiting your decision" by every EVALUATED alias, not an English prefix ([d7573e1](https://github.com/career-ops-hq/career-ops/commit/d7573e189193993c56d19c9216313f0fd4cebee2))
* **web:** require the cv- prefix so the tailored-CV resolvers stop returning the cover letter ([#2156](https://github.com/career-ops-hq/career-ops/issues/2156)) ([414d340](https://github.com/career-ops-hq/career-ops/commit/414d340b4425bf199ddad36dfc0a551da4e99fe0))
* **web:** resolve the tailored CV for THIS application, not the newest for the company ([ca11627](https://github.com/career-ops-hq/career-ops/commit/ca116279d3a5ba9a18e57e3f03f056066c178649))
* **web:** self-host the production fonts so the app starts without Google ([a2e46c3](https://github.com/career-ops-hq/career-ops/commit/a2e46c329fa9819ca6748a437c4ecdbdac4a6ec2))
* **web:** tell the beta reporter's user when the dupe search could not run ([77bf490](https://github.com/career-ops-hq/career-ops/commit/77bf4906abc5c5f63ac07a6c27a7f24c1d03683d))

## [0.9.0](https://github.com/santifer/career-ops/compare/web-v0.8.1...web-v0.9.0) (2026-08-31)


### Features

* **web:** add a global "Back to Top" button ([#2821](https://github.com/santifer/career-ops/issues/2821)) ([e5e786b](https://github.com/santifer/career-ops/commit/e5e786b1116e6c5e4c5bd2020f3bc1f6e5dd2058))


### Bug Fixes

* **deps:** refresh web lockfile for Next update ([2ca6c00](https://github.com/santifer/career-ops/commit/2ca6c00fa9d18cb45caef99fea0b97b05971bf55))
* **web:** honour language.modes_dir and language.output on web-triggered runs ([#3253](https://github.com/santifer/career-ops/issues/3253)) ([316906e](https://github.com/santifer/career-ops/commit/316906e64cc779d7580122b1d345c4c06f503a4b))
* **web:** ignore nonfatal CLI stderr on clean run exit ([#1974](https://github.com/santifer/career-ops/issues/1974)) ([7f430ee](https://github.com/santifer/career-ops/commit/7f430eeab07b8bd514295fd02aec571c42699d1e))
* **web:** only surface follow-ups that are actually due ([#2157](https://github.com/santifer/career-ops/issues/2157)) ([82e1055](https://github.com/santifer/career-ops/commit/82e10559beb8c80d8a50bcd456e1a893e8ba76f8))
* **web:** regenerate the nested web/ lockfile on postcss bumps ([dba2a2e](https://github.com/santifer/career-ops/commit/dba2a2ed7e6317e5962be51c2fe680376221e0de))
* **web:** show a cause-specific hint on job failure instead of an always-auth prompt ([#2158](https://github.com/santifer/career-ops/issues/2158)) ([d372908](https://github.com/santifer/career-ops/commit/d37290897f15f5284788c34cafcdabd3bd56f5bf))
* **web:** show Via attribution for confidential employers ([f749939](https://github.com/santifer/career-ops/commit/f7499392ff75bf966693bdae535f785743ad300d))
* **web:** stop evaluation tables collapsing to one word per line ([#3254](https://github.com/santifer/career-ops/issues/3254)) ([b3c1e12](https://github.com/santifer/career-ops/commit/b3c1e127e02c588aeefb8d02d14759706ecf1fc2))
* **web:** stop tracing runtime data paths ([0a9d71f](https://github.com/santifer/career-ops/commit/0a9d71fe94286bfe26cdd99e5d7b3d50b27a948a))
* **web:** tab label spacing and report table word-breaking ([#3160](https://github.com/santifer/career-ops/issues/3160)) ([102560b](https://github.com/santifer/career-ops/commit/102560bb904f5d107338719f8ce3bdce8d9399e5))
* **web:** use next/link for decision-card report link ([#1931](https://github.com/santifer/career-ops/issues/1931)) ([e7b38b3](https://github.com/santifer/career-ops/commit/e7b38b3e086540060f5f5704afd55ea5fa4a4a3c))

## [0.8.1](https://github.com/santifer/career-ops/compare/web-v0.8.0...web-v0.8.1) (2026-08-27)


### Bug Fixes

* **web:** classify a tracker-lock filesystem failure as itself, not as contention ([#3138](https://github.com/santifer/career-ops/issues/3138)) ([cf880eb](https://github.com/santifer/career-ops/commit/cf880eb55945019663e1b423499041097cb24ccd))
* **web:** key company logos with the Unicode-aware normalizer so non-Latin names don't collide ([#3134](https://github.com/santifer/career-ops/issues/3134)) ([7b9f858](https://github.com/santifer/career-ops/commit/7b9f8588f57d3313265c49f37d2055bb533a7d08))
* **web:** salvage truncated JSON at each prefix's own depth, not one global pad ([#3142](https://github.com/santifer/career-ops/issues/3142)) ([a308bc5](https://github.com/santifer/career-ops/commit/a308bc5cc96197f3ed84ac75493d75c45a770f02))
* **web:** stop hiding an employer's whole board after one evaluation ([b56cde5](https://github.com/santifer/career-ops/commit/b56cde551d84ad5c28d7ea8b99edcc450a2b8b4c))
* **web:** stop killing evaluate runs at 285s and misreporting the kill ([#3124](https://github.com/santifer/career-ops/issues/3124)) ([8a245ed](https://github.com/santifer/career-ops/commit/8a245edd677598aa539e74c7565be44b7676e4ab))

## [0.8.0](https://github.com/santifer/career-ops/compare/web-v0.7.1...web-v0.8.0) (2026-08-25)


### Features

* **web:** restrict the local dashboard API to same-origin and loopback ([b3974e6](https://github.com/santifer/career-ops/commit/b3974e6104d83c2714fd0d071898a7c7b9f68726))


### Bug Fixes

* **deps:** update web npm dependencies (major) ([1207eae](https://github.com/santifer/career-ops/commit/1207eae4b5799cb92602c99737fd2f0cee1319c9))
* **web:** give the methodology link a real tap target and a new-tab cue ([#3023](https://github.com/santifer/career-ops/issues/3023)) ([344a116](https://github.com/santifer/career-ops/commit/344a116de15fd98c1e1d48aae9bf08bbdc4f067e))
* **web:** keep child stderr out of the status response on the crash path ([#3022](https://github.com/santifer/career-ops/issues/3022)) ([883ebec](https://github.com/santifer/career-ops/commit/883ebec33c1c775bb295c4b4eecca31fc53066da))
* **web:** keep the query string in the Explore dedup key so distinct postings don't collapse ([#3082](https://github.com/santifer/career-ops/issues/3082)) ([275e213](https://github.com/santifer/career-ops/commit/275e2137fb804a762caed8bed34194c5920b71c4))
* **web:** keep the run stream alive during silent agent phases ([#3026](https://github.com/santifer/career-ops/issues/3026)) ([aaeb114](https://github.com/santifer/career-ops/commit/aaeb114238283ce3cc44b7b3e2168ed2d22c56a8))
* **web:** report the uncapped weekly match count while keeping the render bounded ([#2662](https://github.com/santifer/career-ops/issues/2662)) ([6e9f029](https://github.com/santifer/career-ops/commit/6e9f0299dff6fc0903b97b349390408d1f859571))
* **web:** stamp pipeline first_seen with the local day, not UTC ([#3081](https://github.com/santifer/career-ops/issues/3081)) ([809e93b](https://github.com/santifer/career-ops/commit/809e93b419094dcc77c8f3d3f1a1c31c578a547a))

## [0.7.1](https://github.com/santifer/career-ops/compare/web-v0.7.0...web-v0.7.1) (2026-08-20)


### Bug Fixes

* **web:** block_hard survives the Explore round-trip — type, URL params, seed and serializer ([#3102](https://github.com/santifer/career-ops/issues/3102)) ([89d6b1b](https://github.com/santifer/career-ops/commit/89d6b1b708454cca863bcf11464c87b76400b14e))
* **web:** persist the only installed CLI so jobs can start ([#2966](https://github.com/santifer/career-ops/issues/2966)) ([e80bf7e](https://github.com/santifer/career-ops/commit/e80bf7e60ce95e92dcd7501f97fda092b60b8f95))
* **web:** resolve 27 unmapped states.yml aliases and fix the Turkish status fold ([#2918](https://github.com/santifer/career-ops/issues/2918)) ([360ce49](https://github.com/santifer/career-ops/commit/360ce490c2e8d610a76767261679ed6b02880c9c))
* **web:** resolve company logos by name, not one guessed domain ([#2942](https://github.com/santifer/career-ops/issues/2942)) ([6096fc9](https://github.com/santifer/career-ops/commit/6096fc9497f3d8bd920d2eaa83c13c30fa989f3d))
* **web:** safe Codex AI-search exec with mtime-keyed capability cache ([#2361](https://github.com/santifer/career-ops/issues/2361)) ([699f506](https://github.com/santifer/career-ops/commit/699f506f62427cdb5a93bef8247eb6c1fd6418ef))
* **web:** stop first-run from claiming no setup ([#2965](https://github.com/santifer/career-ops/issues/2965)) ([f028012](https://github.com/santifer/career-ops/commit/f0280129e63a063a88b00598cc09747cd70bc19e))
* **web:** take the core followups lock so web writes cannot race the seeder ([#3034](https://github.com/santifer/career-ops/issues/3034)) ([3b761b0](https://github.com/santifer/career-ops/commit/3b761b09b2979eedf4eadbd9d3c24b9d61462f04))
* **web:** Today primary action opens the report ([#2967](https://github.com/santifer/career-ops/issues/2967)) ([74781e6](https://github.com/santifer/career-ops/commit/74781e6d66784bff97e15c507db7383a7fa2ab59))

## [0.7.0](https://github.com/santifer/career-ops/compare/web-v0.6.1...web-v0.7.0) (2026-08-18)


### Features

* **web:** give the Apply page a way back and a way to record that you applied ([#2735](https://github.com/santifer/career-ops/issues/2735)) ([05cc972](https://github.com/santifer/career-ops/commit/05cc972c2d45471ba45a8457c83f488915fc4fa6))


### Bug Fixes

* **deps:** make js-yaml imports work on both 4.x and 5.x ([#2656](https://github.com/santifer/career-ops/issues/2656)) ([6466b18](https://github.com/santifer/career-ops/commit/6466b18382aa2cb9390f5d2425a63ae36bcea085))
* **deps:** patch both HIGH advisories in web (js-yaml 4.3.1, nanoid 3.3.18) ([a094ec9](https://github.com/santifer/career-ops/commit/a094ec9ddbe8f21e8db6dba87f548532af2a820e))
* **deps:** raise the js-yaml floor to ^4.3.1 and guard it ([#2767](https://github.com/santifer/career-ops/issues/2767)) ([5b18a96](https://github.com/santifer/career-ops/commit/5b18a960da803477a475a1856138561f83edc035))
* **keys:** stop the dotted-I fix from collapsing Polish, Lithuanian and Maltese ([5df43e7](https://github.com/santifer/career-ops/commit/5df43e7133745ad814421f2dd4c5afce2e75c0e1))
* **keys:** stop the Turkish dotted capital from splitting one employer in two ([462d276](https://github.com/santifer/career-ops/commit/462d27653eda17c3305dfe74f2ecdc5b21fb79e6))
* **scan:** take the shared lock for scan-history.tsv appends ([#2639](https://github.com/santifer/career-ops/issues/2639)) ([8e264c4](https://github.com/santifer/career-ops/commit/8e264c4b24a04fc6f0799b2e5c9a0479ed4e16e0))
* **web:** add Grok Build CLI to the web runtime picker ([#2688](https://github.com/santifer/career-ops/issues/2688)) ([af0d818](https://github.com/santifer/career-ops/commit/af0d8183937a43397a127e75967b906fece86364))
* **web:** analytics tells an offer-holder they have 0 interviews (and nudges them to try harder) ([#2410](https://github.com/santifer/career-ops/issues/2410)) ([8f2b415](https://github.com/santifer/career-ops/commit/8f2b41505997c0f15d86ee617304701239328a12))
* **web:** anchor the fallback stderr classifier so a word can't fail a run ([#2882](https://github.com/santifer/career-ops/issues/2882)) ([be62e3e](https://github.com/santifer/career-ops/commit/be62e3ef28fcbcc18f1cddec3269c8da00be645c))
* **web:** carry the posted: segment so web evaluations reach the POSTED column ([#2899](https://github.com/santifer/career-ops/issues/2899)) ([6eece73](https://github.com/santifer/career-ops/commit/6eece731b36ea91286e984289518839d9ab5c342))
* **web:** detect OpenCode in its default install directory ([#1794](https://github.com/santifer/career-ops/issues/1794)) ([c10b887](https://github.com/santifer/career-ops/commit/c10b88764a793e4176688f60aa066e96eff1c3a4))
* **web:** emit the posting URL in the tracker-additions TSV so web runs join the dedup ([#2833](https://github.com/santifer/career-ops/issues/2833)) ([3c68721](https://github.com/santifer/career-ops/commit/3c68721fc28b98fc127ff9f5a36ac71188215750))
* **web:** enforce that no runtime grants itself blanket write permission ([#2875](https://github.com/santifer/career-ops/issues/2875)) ([9ba6ebf](https://github.com/santifer/career-ops/commit/9ba6ebf2f94dbd2772af9b32572af25429b303fc))
* **web:** finish Unicode company keys for explore + registry ([#2668](https://github.com/santifer/career-ops/issues/2668)) ([c294242](https://github.com/santifer/career-ops/commit/c294242dbb6a78a03bac738f397c568c02316971))
* **web:** fold Turkish dotted capitals in status keys, and stop hand-copying the state list ([#2786](https://github.com/santifer/career-ops/issues/2786)) ([e1a0961](https://github.com/santifer/career-ops/commit/e1a09616818d2dd84b249a7805078bbfeefae669))
* **web:** keep Codex JSONL + exit code authoritative for web scoring ([#2102](https://github.com/santifer/career-ops/issues/2102)) ([2d43601](https://github.com/santifer/career-ops/commit/2d436019b60484e97576dd36e9ce324d2585cd6a))
* **web:** let the pipeline table scroll horizontally instead of clipping on narrow screens ([#2363](https://github.com/santifer/career-ops/issues/2363)) ([632031c](https://github.com/santifer/career-ops/commit/632031c9cb8ae95311a36310bb6cd2713497136c))
* **web:** make the tracker reader agree with parseTrackerRow on row shape ([#2565](https://github.com/santifer/career-ops/issues/2565)) ([4fea438](https://github.com/santifer/career-ops/commit/4fea43835e940be62011f12afab4f35cb265c4ac))
* **web:** prevent Codex run jobs from waiting on stdin ([#1973](https://github.com/santifer/career-ops/issues/1973)) ([9a139a2](https://github.com/santifer/career-ops/commit/9a139a2aac44ae5e8da8e372a587a322ba99f149))
* **web:** read target_roles with the shape it is actually written in ([#2750](https://github.com/santifer/career-ops/issues/2750)) ([5f5c06d](https://github.com/santifer/career-ops/commit/5f5c06d4b257b4ef55dfedc2f1d1c0eb26bc9789))
* **web:** show the retry card, not the update-checkout panel, for runtime scan errors ([#1904](https://github.com/santifer/career-ops/issues/1904)) ([29c0d69](https://github.com/santifer/career-ops/commit/29c0d69cb0e2c2c3507e2712eaf04f1633244722))
* **web:** skip {n}-RESERVED.md sentinels when looking up reports ([#1967](https://github.com/santifer/career-ops/issues/1967)) ([5f4842e](https://github.com/santifer/career-ops/commit/5f4842e513fe45092395254ba51bc220676e598a))
* **web:** stop the 16-chip cap from truncating the user's own portals.yml ([#2749](https://github.com/santifer/career-ops/issues/2749)) ([a5af949](https://github.com/santifer/career-ops/commit/a5af94900b981105f2560ee271e22a00479093a9))
* **web:** strip the author letter from any lettered block, not just A-G ([#2420](https://github.com/santifer/career-ops/issues/2420)) ([630709a](https://github.com/santifer/career-ops/commit/630709a3cad0297b7305752cfdf6ed5b0469b4d8))
* **web:** take the core tracker lock in POST /api/status ([#2903](https://github.com/santifer/career-ops/issues/2903)) ([d9c4fd0](https://github.com/santifer/career-ops/commit/d9c4fd0a0fa191717f1f68663b5eaa11c0351ea6))

## [0.6.1](https://github.com/santifer/career-ops/compare/web-v0.6.0...web-v0.6.1) (2026-08-10)


### Bug Fixes

* **web:** derive company matching keys from the core, not an ASCII-only copy ([#2667](https://github.com/santifer/career-ops/issues/2667)) ([9b6582c](https://github.com/santifer/career-ops/commit/9b6582c01c381e6ab22ed674be7f7ef9f13d48df))
* **web:** re-read states.yml when it changes instead of caching it for the process lifetime ([#2590](https://github.com/santifer/career-ops/issues/2590)) ([2a2e09e](https://github.com/santifer/career-ops/commit/2a2e09e61275e18a2331c1fee39bec3225f9f01c))
* **web:** route Today's "See all N" link to the fresh-matches view ([#1790](https://github.com/santifer/career-ops/issues/1790)) ([5fcc727](https://github.com/santifer/career-ops/commit/5fcc72773b711be59f8212536df27ea6fd79f88d))
* **web:** take Write/Edit away from the dashboard's pdf mode ([#2508](https://github.com/santifer/career-ops/issues/2508)) ([1301ed4](https://github.com/santifer/career-ops/commit/1301ed4ccc4b1ead8b7eca024135ad4d1d63932c))

## [0.6.0](https://github.com/santifer/career-ops/compare/web-v0.5.0...web-v0.6.0) (2026-08-04)


### Features

* **web:** Follow-up Tracker page with logging, history, and cadence settings ([#1422](https://github.com/santifer/career-ops/issues/1422)) ([6554de6](https://github.com/santifer/career-ops/commit/6554de6dcd28b95556e95ae220aebc719cc7a2a0))


### Bug Fixes

* **dashboard:** localize the hired status label and buffer split stream openers ([#2295](https://github.com/santifer/career-ops/issues/2295)) ([8f5d10d](https://github.com/santifer/career-ops/commit/8f5d10d6aa97438a4ac3908814456df5a8cf4083))
* **deps:** update npm dependencies (+ Dockerfile playwright pins, web lockfile sync) ([f154f59](https://github.com/santifer/career-ops/commit/f154f5938fed43a37ab5e57efee1c45d664cdc3f))
* **web:** render PDFs from the backend instead of the spawned agent ([#2182](https://github.com/santifer/career-ops/issues/2182)) ([fef3ff2](https://github.com/santifer/career-ops/commit/fef3ff2e228cc14e55df4ced958e4b0aa630ec65))

## [0.5.0](https://github.com/santifer/career-ops/compare/web-v0.4.0...web-v0.5.0) (2026-07-30)


### Features

* **compliance:** check-table-freshness.mjs — staleness validator for jurisdiction tables (closes [#2036](https://github.com/santifer/career-ops/issues/2036)) ([1e83f67](https://github.com/santifer/career-ops/commit/1e83f6711e5e1587fc1d220b40eb925b8ef73542))
* **oferta/apply:** immigration-status requirement overreach — jurisdiction table + posting signal + form warning ([2a681d1](https://github.com/santifer/career-ops/commit/2a681d129a5ad2fb1b191072dac74a0a90ea6cb5))
* **oferta/apply:** jurisdiction-prohibited content signal — table + Block G + apply-form warning ([d8dac75](https://github.com/santifer/career-ops/commit/d8dac7589b228051abe79ca3acf4014cf8b9c6fb))
* **oferta:** agency licensing check — jurisdiction table + registry pointer for agency-mediated postings (closes [#2037](https://github.com/santifer/career-ops/issues/2037)) ([10bf77f](https://github.com/santifer/career-ops/commit/10bf77fb7c5c2f8eb6ca1a03ba91736f5bf95ca3))


### Bug Fixes

* **web:** add Hired to the states.ts FALLBACK so the degraded path accepts it ([#2282](https://github.com/santifer/career-ops/issues/2282)) ([fd112c9](https://github.com/santifer/career-ops/commit/fd112c972d23cf0028e0411f36f67b1adf5520db))
* **web:** label-aware pipeline.md reader — posted:/trust:/note: never misread as columns ([6c75d9a](https://github.com/santifer/career-ops/commit/6c75d9aa03c919803ffe6939b2ba6f1cf7238db6))
* **web:** propagate the Hired terminal-success state across the whole dashboard ([#2250](https://github.com/santifer/career-ops/issues/2250)) ([29503dc](https://github.com/santifer/career-ops/commit/29503dca07c4f1725675299db48685565f159acb))

## [0.4.0](https://github.com/santifer/career-ops/compare/web-v0.3.0...web-v0.4.0) (2026-07-28)


### Features

* **providers:** add VDAB zero-auth provider ([#2084](https://github.com/santifer/career-ops/issues/2084)) ([6164384](https://github.com/santifer/career-ops/commit/6164384768fa47b7e164e2c36f53e86b2fd620cc))


### Bug Fixes

* **deps:** update dependency next to v16.2.11 [security] ([#2198](https://github.com/santifer/career-ops/issues/2198)) ([b6d1c87](https://github.com/santifer/career-ops/commit/b6d1c871d985c278af51d26fa51ef09274c1076b))
* **web:** resolve nested postcss and sharp advisories via overrides ([#2216](https://github.com/santifer/career-ops/issues/2216)) ([ec02af8](https://github.com/santifer/career-ops/commit/ec02af816abc81b500475f81bf1c2753727a1e79))

## [0.3.0](https://github.com/santifer/career-ops/compare/web-v0.2.0...web-v0.3.0) (2026-07-07)


### Features

* **patterns:** per-agency advance-rate analysis from the Via channel ([b6ce551](https://github.com/santifer/career-ops/commit/b6ce551e4404f15b20404ecc642886cfe8a2c4c5))
* **tracker:** Via channel — end employer vs recruiter/agency intermediary ([#1599](https://github.com/santifer/career-ops/issues/1599)) ([b66c0b4](https://github.com/santifer/career-ops/commit/b66c0b4a76e9f3738bbddac2ebeb612053e0a9cc))


### Bug Fixes

* **deps:** update npm dependencies ([#1593](https://github.com/santifer/career-ops/issues/1593)) ([253c571](https://github.com/santifer/career-ops/commit/253c5719df403cdaa493db27cdd17349f54f7889))
* **tracker:** retrofit remaining positional readers onto the shared header-aware parser ([#1598](https://github.com/santifer/career-ops/issues/1598)) ([369a5ff](https://github.com/santifer/career-ops/commit/369a5ffcf6623750fcbedbd16be7d3c1c84f1111))
* **web:** 44px tap-targets at the component level ([#1629](https://github.com/santifer/career-ops/issues/1629)) ([388542f](https://github.com/santifer/career-ops/commit/388542f3c0a2f82eeac83be8db5b616c213225b9))
* **web:** contrast tokens — AA across both themes ([#1627](https://github.com/santifer/career-ops/issues/1627)) ([ee89bea](https://github.com/santifer/career-ops/commit/ee89bea997702d40d1cc01620f727bbb66146b9b))
* **web:** portals copy + analytics semantics ([#1628](https://github.com/santifer/career-ops/issues/1628)) ([f8daa19](https://github.com/santifer/career-ops/commit/f8daa19d8ea164dd2bbb63834f2d048a34ccaa63))
* **web:** ux-audit cleanup — CostBadge global CSS + last sub-44 stragglers ([#1648](https://github.com/santifer/career-ops/issues/1648)) ([786b960](https://github.com/santifer/career-ops/commit/786b960c2761e88a534886eafdc9d59f82aba56b))

## [0.2.0](https://github.com/santifer/career-ops/compare/web-v0.1.0...web-v0.2.0) (2026-07-05)


### Features

* experimental local-first web UI (opt-in alpha) ([#1451](https://github.com/santifer/career-ops/issues/1451)) ([1791dc4](https://github.com/santifer/career-ops/commit/1791dc4e3a14aeb10decd852c927bb636aefe00d))
* **pipeline:** optional per-offer note in the pipeline writer ([#1483](https://github.com/santifer/career-ops/issues/1483)) ([6435b1a](https://github.com/santifer/career-ops/commit/6435b1a4dc93a9d441df8768e481d878e3309ae3))
* **web:** Config microcopy humanized (P1.5) ([#1538](https://github.com/santifer/career-ops/issues/1538)) ([8ae3475](https://github.com/santifer/career-ops/commit/8ae347502b8380692a5f80f490bc59f20d1c8491))
* **web:** cost affordance — CostBadge muted (P1.6) ([#1536](https://github.com/santifer/career-ops/issues/1536)) ([b212bb3](https://github.com/santifer/career-ops/commit/b212bb3591de4c374347dec40fc400c4d6ab9bda))
* **web:** dedupe bug reports at write — stable fingerprint + click-gated similar-issue search ([#1473](https://github.com/santifer/career-ops/issues/1473)) ([e13a4f3](https://github.com/santifer/career-ops/commit/e13a4f37d6df9d21c0acca1d1716993df036e01d))
* **web:** empty-state free-scan button (P0.1) ([#1534](https://github.com/santifer/career-ops/issues/1534)) ([28f12e3](https://github.com/santifer/career-ops/commit/28f12e39e3e41104bb7a1f3650a0a508701f82fe))
* **web:** extract cleanChips to a tested module + tab/CR paste delimiter ([#1516](https://github.com/santifer/career-ops/issues/1516)) ([7e676f4](https://github.com/santifer/career-ops/commit/7e676f403e16c84231bb08669c79218615a88c83))
* **web:** inbox triage — Abundance → Triage → Shortlist → Opt-in Score ([#1569](https://github.com/santifer/career-ops/issues/1569)) ([f1e6cc0](https://github.com/santifer/career-ops/commit/f1e6cc0ef2dae1f134e9d6bbb152611107a36308))
* **web:** mobile tap-targets ≥44px + FAB clearance ([#1542](https://github.com/santifer/career-ops/issues/1542)) ([7f6fd1c](https://github.com/santifer/career-ops/commit/7f6fd1c8f34fd0137a995bd2bb4b1f295c8a9303))
* **web:** orange hierarchy — brand-soft Mark-applied + inbox cost legend (P1.4) ([#1537](https://github.com/santifer/career-ops/issues/1537)) ([85d8290](https://github.com/santifer/career-ops/commit/85d829018c7b7225a1bbd547c53b817fd165924d))
* **web:** report progressive disclosure (P0.3+P1.8) ([#1535](https://github.com/santifer/career-ops/issues/1535)) ([30fa1d1](https://github.com/santifer/career-ops/commit/30fa1d19d00bf9a269adcef6778c52a1627d668c))
* **web:** richer bug-report diagnostics — data-shape fingerprint, core version, API errors ([#1469](https://github.com/santifer/career-ops/issues/1469)) ([6a13d8a](https://github.com/santifer/career-ops/commit/6a13d8a7a5448c5f488cac1631a1da471c070335))


### Bug Fixes

* correctness sweep across tracker, providers, and eval reporting ([#1528](https://github.com/santifer/career-ops/issues/1528)) ([bd2a44f](https://github.com/santifer/career-ops/commit/bd2a44f4ee1ea6c6def70200d7750969e67ebadf)), closes [#1527](https://github.com/santifer/career-ops/issues/1527)
* **web:** bump FOLLOW-UPS DUE tap-targets to 44px on mobile ([#1568](https://github.com/santifer/career-ops/issues/1568)) ([f5e8362](https://github.com/santifer/career-ops/commit/f5e836268c8a16707566becb51675d0b52a670dd))
* **web:** pin turbopack.root to prevent Windows postcss OOM ([#1530](https://github.com/santifer/career-ops/issues/1530)) ([8560153](https://github.com/santifer/career-ops/commit/8560153ad8aa37a3993418d32f951f25c868c6c4))
* **web:** point the 'Get one free' link at the free-AI-engine guide ([#1540](https://github.com/santifer/career-ops/issues/1540)) ([8369b40](https://github.com/santifer/career-ops/commit/8369b4001ba63be78818240b9dbc3aa94aebe2e8))
* **web:** restore the report-a-bug kit lost between the RC branch and main ([#1456](https://github.com/santifer/career-ops/issues/1456)) ([b11231f](https://github.com/santifer/career-ops/commit/b11231ffc77dfbd36b745b35df0b6ded3bb73720))
