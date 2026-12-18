-- Golden Corpus: real SQLite schema v1 (commit 36807e918, user_version=1)
-- Frozen historical SQLite corpus fixture. Never regenerate when changing runtime code.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE runtime_identity (
  slot INTEGER PRIMARY KEY CHECK(slot = 1),
  id   TEXT NOT NULL
) STRICT;
CREATE TABLE sessions (
  sid           INTEGER PRIMARY KEY,
  runtime       TEXT NOT NULL,
  kind          TEXT NOT NULL,
  journal       TEXT NOT NULL,
  revision      INTEGER NOT NULL CHECK(revision > 0),
  generation    INTEGER NOT NULL,
  scope         TEXT,
  binding_hash  BLOB,
  binding       TEXT,
  title         TEXT,
  status        TEXT,
  custody       TEXT,
  wake_at       INTEGER,
  created_at    INTEGER,
  updated_at    INTEGER,
  activity_time INTEGER AS (coalesce(updated_at, created_at, -1)) VIRTUAL,
  last_request  TEXT,
  last_digest   BLOB,
  last_input    BLOB,
  UNIQUE(runtime, kind, journal)
) STRICT;
CREATE TABLE expired_sessions (
  runtime TEXT NOT NULL,
  journal TEXT NOT NULL,
  scope   TEXT,
  PRIMARY KEY(runtime, journal)
) STRICT, WITHOUT ROWID;
CREATE TABLE blobs (
  id        INTEGER PRIMARY KEY,
  sha256    BLOB NOT NULL UNIQUE,
  codec     INTEGER NOT NULL,
  raw_bytes INTEGER NOT NULL CHECK(raw_bytes >= 0),
  data      BLOB NOT NULL
) STRICT;
CREATE TABLE session_blobs (
  sid     INTEGER NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  blob_id INTEGER NOT NULL REFERENCES blobs(id),
  PRIMARY KEY(sid, blob_id)
) STRICT, WITHOUT ROWID;
CREATE TABLE entities (
  sid      INTEGER NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  entity   TEXT NOT NULL,
  id       TEXT NOT NULL,
  revision INTEGER NOT NULL,
  status   TEXT,
  deadline INTEGER,
  payload  TEXT,
  blob_id  INTEGER REFERENCES blobs(id),
  PRIMARY KEY(sid, entity, id)
) STRICT, WITHOUT ROWID;
CREATE TABLE events (
  sid        INTEGER NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  ev_id      INTEGER NOT NULL,
  revision   INTEGER NOT NULL,
  call_id    TEXT NOT NULL,
  thread_id  TEXT NOT NULL,
  parent_id  TEXT,
  kind       TEXT NOT NULL,
  primary_io INTEGER NOT NULL DEFAULT 0,
  published  INTEGER NOT NULL DEFAULT 0,
  payload    TEXT,
  blob_id    INTEGER REFERENCES blobs(id),
  PRIMARY KEY(sid, ev_id)
) STRICT, WITHOUT ROWID;
CREATE TABLE receipts (
  sid       INTEGER NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  request   TEXT NOT NULL,
  revision  INTEGER NOT NULL,
  digest    BLOB NOT NULL,
  input_ref BLOB,
  states    TEXT,
  PRIMARY KEY(sid, request)
) STRICT, WITHOUT ROWID;
CREATE TABLE namespaces (
  runtime   TEXT NOT NULL,
  namespace TEXT NOT NULL,
  revision  INTEGER NOT NULL CHECK(revision > 0),
  PRIMARY KEY(runtime, namespace)
) STRICT, WITHOUT ROWID;
CREATE TABLE state (
  runtime   TEXT NOT NULL,
  namespace TEXT NOT NULL,
  key       TEXT NOT NULL,
  version   INTEGER NOT NULL,
  payload   TEXT,
  blob_id   INTEGER REFERENCES blobs(id),
  PRIMARY KEY(runtime, namespace, key)
) STRICT, WITHOUT ROWID;
CREATE TABLE file_assets (
  digest BLOB PRIMARY KEY,
  bytes  INTEGER NOT NULL CHECK(bytes >= 0)
) STRICT, WITHOUT ROWID;
CREATE TABLE file_pages (
  digest   BLOB NOT NULL REFERENCES file_assets(digest) ON DELETE CASCADE,
  ordinal  INTEGER NOT NULL CHECK(ordinal >= 0),
  chunk_id INTEGER NOT NULL REFERENCES blobs(id),
  PRIMARY KEY(digest, ordinal)
) STRICT, WITHOUT ROWID;
CREATE TABLE file_roots (
  blob_id INTEGER PRIMARY KEY REFERENCES blobs(id) ON DELETE CASCADE,
  digest  BLOB NOT NULL REFERENCES file_assets(digest)
) STRICT, WITHOUT ROWID;
CREATE TABLE staged_chunks (
  handle   TEXT NOT NULL,
  ordinal  INTEGER NOT NULL CHECK(ordinal >= 0),
  chunk_id INTEGER NOT NULL REFERENCES blobs(id),
  PRIMARY KEY(handle, ordinal)
) STRICT, WITHOUT ROWID;
INSERT INTO "runtime_identity" ("slot", "id") VALUES (1, '22222222-2222-4222-8222-222222222222');
INSERT INTO "sessions" ("sid", "runtime", "kind", "journal", "revision", "generation", "scope", "binding_hash", "binding", "title", "status", "custody", "wake_at", "created_at", "updated_at", "last_request", "last_digest", "last_input") VALUES (1, '22222222-2222-4222-8222-222222222222', 'runtime', '22222222-2222-4222-8222-222222222222', 1, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'sha256:659679bc27dcb380ad664eb505e07dcf525b646fbdf25d380a3080e822ef4fc4', X'180586c940310707eba9a22d306080bfa48cd29dcaea3c0bbc17a23ece889cbc', NULL);
INSERT INTO "sessions" ("sid", "runtime", "kind", "journal", "revision", "generation", "scope", "binding_hash", "binding", "title", "status", "custody", "wake_at", "created_at", "updated_at", "last_request", "last_digest", "last_input") VALUES (2, '22222222-2222-4222-8222-222222222222', 'session', 'req-v1-model', 7, 1, NULL, X'f0d3446213dde4cd5dfde53eb1e711cd43ce3e96928037311c3f7ef08e538928', '"v1-model-agent"', 'hello-v1', 'completed', NULL, NULL, 1797607296133, 1797607296185, '1/7', X'72f3acd72580db8a108c730d052c999acc13911cc0ad0361908b69f1e3978066', NULL);
INSERT INTO "sessions" ("sid", "runtime", "kind", "journal", "revision", "generation", "scope", "binding_hash", "binding", "title", "status", "custody", "wake_at", "created_at", "updated_at", "last_request", "last_digest", "last_input") VALUES (3, '22222222-2222-4222-8222-222222222222', 'session', 'req-v1-state', 6, 1, NULL, X'85c71f38c3dc7244cab868e427a1fca12a2192634847ffd4e1106bc33ec65569', '"v1-state-agent"', NULL, 'waiting-for-input', NULL, 4102444800000, 1797607296198, 1797607296215, '1/6', X'461d0ca60023f2e3dae701c57e9cd438c949379348a73bc86d623276787be73f', NULL);
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (1, X'4905c6a8a31a4e5c3cfd28b81004156ff8b4d5cc982b5140dff6b92121de632a', 0, 10, X'2268656c6c6f2d763122');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (2, X'74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b', 0, 4, X'6e756c6c');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (3, X'91f0d80963b3ae51d81e67f336ec912045461bea847953bfe2b0f4c01ad24b68', 1, 545, X'28b52ffd602101d509007658461e7049db6f4d44bdf1d750375464f7fe40d8e98fce4cca24223207aaaa67043d003c003b002d717f6a6e741c3775f6687fae6ca59c63bc2f39b6d4a3674fdb73e7fa336e4f95728da5891920d0c0f7050013062e3ca56162c040444172bce4689808efc0024110120313e560109c2bf89ec7cb0a6d2f77927d691e6dabfdbc95eb283acd883d659b5e267f3e79567999574a6d19e3d8c2248ac3a2c1763a9b4dffb76db2e5fa941f55cabfffd74bfb16317aefd6ffebef6fcdabfd51d51ce2973a3bdfb3a94ffe45d3240c44308b723838b040c49f728006060da3280b16048d232c8c810b4822804018423928cb018bc66030189049bc800504a0844e4b7bd7b54c7667b93eaba7cf9b2edbf9aaefe94627a1b5b46562552f0a004ae11dc42aec738df85f599b6b38b00100fc0c6d4003b0461c7ae10c');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (4, X'a747b7ff5b47d35824b56612019907e57ec94c478f5d38f5e60c844bc7795629', 0, 41, X'7b226465736372697074696f6e223a22222c22696e707574223a7b7d2c226f7574707574223a7b7d7d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (5, X'a7b2268878570408fe24d27a5da1890150646d0e96b50456e840c69713878d07', 1, 7692, X'28b52ffd600c1dbd220086e76b22306fda0683bc7e2f5bddc48d17fb2d9b68806dcae35a0e3d88d0e12bb861444470095f0061005e00130f860d7c9b34449565092f1aa2bb954a03ddb5f98db1c34a552af1a281fdda2a220448e64b72a75febc78eda3ce9f89165e9a8eb6aedb9f3a50fc358396ead4c6731d6a7dd5fc5f9303b7c0bb77936cf3bf9fb046ce032eda69cdc155e04922f2254c77d6388d02d53a7e90a11ae641045616a73e143deabcc637495c149326744d592583ba2c6e18868a03a2ba2a64175f527c9259644bb658919f3518390556e87045619440302050d5c1ab25f90248317110d541abe2c9d9925440d767aefa0af472ecd481ea747e559a225effd0271007a3d777640cd1ff74a6dcef65646702dd852ec43845f5d2aafd6d3665a9aca576358c288fdeb6c7786259449156db6f8b85d8316c863bc34a2277ecca952d48763de8a170db56fea0b51070d526814f8ee21c7ca66bda7600fea4bcaf4103593d6942d0fd6d12038d2ddb2e6cecbaf37bf187b30796ec770461f900083114060405030c0600818040430247900595d4de6ac87a4736768660d2dcdb6b846ce6dadb793cd809e3cce8c39778ac25ceb7179ee02810aa8519a911919114941410a92d62104090291a4949c1e12808220c5a3204431882962882242428840888888cc88d44c920c07f030140d156660780b0b958ae6c9828a9e3f48683b40e98c51258dd8103908525acb102aecb089449c672894d95f9d831d1dd2028717eb9afd0c0e41d96a1f86a06272c8883eb20bf6b747487f11d59c1fc566e8530394c748918444ec9a76f60d80bbc59e26ecfdd21dbae274dd7238824e4d79ae4695e74b7e87e4542dfba00f38ace0e5d84971dcef76535a4ae2f5875b46a7470f6877ce6c85f31bea3e6962b7fcae96c9939f1554c37757dd10b53962e32837bb05e98dc093b6e6469e3e45f415ecd8bb3e4894c39d1a7faa9809ef0ce18ddcee525a1b8e852f4603404aa1c64a01a4ba6e38c7ba0669f26dadb505e733bfc3b047161f0a89e96ca3bd2a11433f821b5ead6e1a200cff4378b5a97c36616e0218226c8bada0e30983664e94b584189faf9015f92d9368061226ea4c83d5a1c80435ff61193335ab53c2c903a5018f30c32d289274322ab901a0ad710c2e7625871dcd5a6142571ac0044216e460bc6961b68c33730c23e9263f47649234a88e004e83696c7780eb0166efd731309829bc72146d462e042aea824c55c83ff508ae2d64f84cb47ad382f046c2683f4256d0cfc057df92bbc24179874d6fd19a9cff334963490ccd42b8841869e3f4f220f4654de1bd2fb0a763bbfcef405bdda79515e1191d1229983d3072ff47cde0b87870676d25a251fc91090fbafff18cf048a5a91ae8e74c5cc4fba72ed355f28208c5e04bfb8257b994e165fda4f8d63e5184a33ff688490d59c284117b15edf0339659488a03e8d32657b7540bbd3a5388469decfdf15e497420d4c9dcbec5910c08d2da81726d7f264e03cdc867e146e41263e84644ae601d1b5b41bb97861407206296748a50a706d05601');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (6, X'fe2f3b4ef49492d81cb350fb689bf9f9dff6cfd1817d72d6ff9fe3350e3d5e6a', 0, 12, X'7b22746f6f6c73223a5b5d7d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (7, X'fd5e732b68540cfb9cfa97d5b1c1cb0eb3d8acdeb8e2ef6314ba98cd9c71f53b', 0, 205, X'7b22616363657373223a7b22646561646c696e65223a343130323434343830303030302c227065726d697373696f6e73223a5b226d6f64656c222c2276312d6d6f64656c2d6167656e74225d2c2270657273697374656e74223a747275657d2c2262696e64696e67223a2276312d6d6f64656c2d6167656e74222c22696e707574223a227368613235363a34393035633661386133316134653563336366643238623831303034313536666638623464356363393832623531343064666636623932313231646536333261227d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (8, X'11a6e836aa8f40c07d27e9e169801b66d0568f378c5b9c89e15035f535c9a99f', 0, 176, X'7b22706f736974696f6e223a2267656e65726174696f6e222c227374617465223a7b226c617374436f6e666967223a7b22636f6e666967223a7b7d2c226c696e6b616765223a227368613235363a39316630643830393633623361653531643831653637663333366563393132303435343631626561383437393533626665326230663463303161643234623638227d2c226e6f74696669636174696f6e73223a5b5d2c227475726e73223a5b5d7d7d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (9, X'2805e67fc8f7b3e15ac7ba637c8b7e238c8ff06a86d5eabe6144d1cd3c161fbe', 1, 1240, X'28b52ffd60d8038d010094022246726f7a656e20736368656d612076312073797374656d20696e737472756374696f6e732e205622010060e50765');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (10, X'539f4dca0cf6b644c025ab7fa3e536bd85f2137caedb70fad178acd1a6b9a335', 0, 177, X'7b22636f6e666967223a7b7d2c22696e707574223a2268656c6c6f2d7631222c22696e737472756374696f6e73526566223a227368613235363a32383035653637666338663762336531356163376261363337633862376532333863386666303661383664356561626536313434643163643363313631666265222c226e6f74696669636174696f6e73223a5b5d2c226f7574707574223a7b7d2c22746f6f6c73223a5b5d2c227475726e73223a5b5d7d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (11, X'e41a079a1285773b66ea9fdc3f537065e221eeec1878876a741a399b81df16ad', 0, 109, X'7b2263616c6c73223a5b5d2c22636f6e74656e74223a2276312d616e73776572222c227374617465223a6e756c6c2c227573616765223a7b22636163686564546f6b656e73223a31302c22696e707574546f6b656e73223a36302c22746f74616c546f6b656e73223a38357d7d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (12, X'8e08b27a59f0a1e48f4322a8c86e4edb13059a8518b02edfa1a95912125c77cb', 0, 232, X'7b22706f736974696f6e223a2266696e697368222c227374617465223a7b226c617374436f6e666967223a7b22636f6e666967223a7b7d2c226c696e6b616765223a227368613235363a39316630643830393633623361653531643831653637663333366563393132303435343631626561383437393533626665326230663463303161643234623638227d2c226e6f74696669636174696f6e73223a5b5d2c227475726e73223a5b7b226964223a227265712d76312d6d6f64656c2f63616c6c2f32222c226e6f74696669636174696f6e73223a5b5d2c22726573756c7473223a5b5d7d5d7d7d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (13, X'230c6ed1cf5bac5248c96837385eaaa0982def478f00b8632d49fe8dd074aa28', 0, 11, X'2276312d616e7377657222');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (14, X'e0d41130975a05fd62711ef071dc65dcef8ae79c3619662aff6595efb67bb000', 0, 202, X'7b22696e707574223a2268656c6c6f2d7631222c226c617374436f6e666967223a7b22636f6e666967223a7b7d2c226c696e6b616765223a227368613235363a39316630643830393633623361653531643831653637663333366563393132303435343631626561383437393533626665326230663463303161643234623638227d2c227475726e73223a5b7b226964223a227265712d76312d6d6f64656c2f63616c6c2f32222c226e6f74696669636174696f6e73223a5b5d2c22726573756c7473223a5b5d7d5d7d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (15, X'707e6bcdeaabc1c28fc9e585fb9d2ee83233669e941ac3a9954eeccb565f6fdd', 1, 551, X'28b52ffd6027010d080022cf312a90a7e9ffffff7f7df9112a04b649d96fbda42d126b5f6eaba144414488ff07963465bc13b3cf1299294255d4461b6ec218264928128bc2304c91244cfb233dcbe01eaa5d25c745be5a82beaab743151a10c241fbd3b8d282c6afaa7a033736bf5da3a9bf18dce74b614bfba31ba80b06f7bc755c046ef2e682319008d69e1a19002060c048852d0e0d0f6c52c8a9e84bd97109edacdb51232812386edf73a7da5b8ae07e1dc1cac9fbe8849b105a8e1a49eecd075d4e0a4997cf69c1db21b41d6d74b0be5301140029ebe10d025a6ce062bfc54d399f0961d08d10596ba4135c0182411afa488b610f979c21bb1903d2b1d8aa9866136d8179d9ac130a');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (16, X'bfb2c640d178b748475d24a495bea20469fa9fdd1779fc54bd1576ce67d953ec', 1, 840, X'28b52ffd604802bd0c00c660581e604bdbc3b218d61fb5fb8f9a42a29118320c60222bb22b93d7464010dc0a500056004800afd7a819b3b766e9ebaca5595990a48db130fb9aee72717f29538d79d789fc9817b53546cbc977e8e9e9bd946b6389f813ae4fc98fc4e3038539ccbb02601e0ee3d012661e060ea33040100d4130f310ad79ff2959f19ef5a7b3df58b882b21cc62181082812ac48121225c1188b87c328162549404018c33476a5c0175e1ac218898402721824412c0aed0ddedae76322eb7657b8cba919a9f5cd4ce992ba5f5bf6a8e8db01c85e572d7fd675954e2d5f100a03ba337b22d57d7a253facf7d71753c910c3c4f4c618532ff237e7a97b639bb8f5f1d5bd7526c33b9ba8b869434a95b7ef3d475fefcd7d9dd8bf298b25491463102c16c6b1206ec0010168612f71d76aa694f649c7d7d4f075a956dbbed0d7d945e7502632758aa92dc5f07fb1a516b3b3ec74ff56179d5696ce3ab8af526d4addacab5d73a647cf2d12005ff01773800f811c3a00640793630fc2598375a580b80600b601408c1a589202003f0088d1020ba5d0ac05608d38f4c219');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (17, X'e33f753fa16bd8e47ce6e6e522a6a91add859aa2e16c2265c4b87f95962238f9', 0, 21, X'7b226b696e64223a2273746174655f72656164227d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (18, X'e8f5f8ca39bdee826acfa59c35abde6565b1b64b7e9f9cb0e37c0cc416eaaee5', 1, 532, X'28b52ffd601401bd08003650362a80b7e9333003333813ed4660f39b948dd69bd686fc7fe9e641cc2142044dbfed166d753adb54e20c301027002c002900ed9e7c6f9ba34a927bd3b109a165564e5e4827dc9c34922eb5712fd282b743683bdad8b03aa7023d35320040c080910b4b302c34b04923a7a22fe5e71cedacdb512328123cb78ee34eb5b714c1fdfa8115d20454bb4acf49beaa3fe0c6e6b76b34f51783fb7c2d2cd10ee907d4c5c43dce3e27819bbcb9600ce48135554bd057f56e34a101211cb43b1a5752d0f855558ffad086ab308651100a44626118a65014a6fd919e9db827160025f34005013633045cbcc0292bfed6c26f10d36243a5b58e823e9f094d78d3a335e39b804b7067286cc680144f6c554cb38966859943112614');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (19, X'fc6c0f709a4a63ff268c39fc56c2cacef7e5e29cfde4841d8da4569025b66cde', 0, 22, X'7b226b696e64223a2273746174655f7772697465227d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (20, X'8a5b0c027112d95d4d18f81057e198bf13ed3d7989670aedcb9ec29b5e6906bf', 0, 224, X'7b22616363657373223a7b22646561646c696e65223a343130323434343830303030302c227065726d697373696f6e73223a5b2273746174655f72656164222c2273746174655f7772697465222c2276312d73746174652d6167656e74225d2c2270657273697374656e74223a747275657d2c2262696e64696e67223a2276312d73746174652d6167656e74222c22696e707574223a227368613235363a37343233346539386166653734393866623564616631663336616332643738616363333339343634663935303730336238633031393839326639383262393062227d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (21, X'be1447ae295493f8cd077d571cc6f103b276616bf36da6004cdf266b787b2688', 0, 53, X'7b226b6579223a226e6f7465222c2276616c7565223a22707269766174652d76312d76616c7565222c2276657273696f6e223a307d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (22, X'2430f1a2ad2982d0067885488a4c89e21ad1d7c83b115ba8f1b20acc88dfaea8', 0, 13, X'7b2276657273696f6e223a317d');
INSERT INTO "blobs" ("id", "sha256", "codec", "raw_bytes", "data") VALUES (23, X'cee343505137ba7f862f2daeacf449cfeca2b159397e3ea1398765fe724377ad', 0, 42, X'7b22706f736974696f6e223a2277616974222c227374617465223a7b227361766564223a747275657d7d');
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 1);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 2);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 2);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 3);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 4);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 4);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 5);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 6);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 7);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 8);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 9);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 10);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 11);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 12);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 13);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (2, 14);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 15);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 16);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 17);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 18);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 19);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 20);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 21);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 22);
INSERT INTO "session_blobs" ("sid", "blob_id") VALUES (3, 23);
INSERT INTO "entities" ("sid", "entity", "id", "revision", "status", "deadline", "payload", "blob_id") VALUES (2, 'call', 'req-v1-model/call/1', 6, 'completed', 4102444800000, '{"admittedRevision":1,"binding":"v1-model-agent","createdAt":1797607296133,"deadline":4102444800000,"endedAt":1797607296184,"id":"req-v1-model/call/1","input":"sha256:4905c6a8a31a4e5c3cfd28b81004156ff8b4d5cc982b5140dff6b92121de632a","outcome":{"status":"completed","value":"sha256:230c6ed1cf5bac5248c96837385eaaa0982def478f00b8632d49fe8dd074aa28"},"outcomeRevision":6,"parent":null,"phase":"waiting","release":"released","snapshot":"sha256:e0d41130975a05fd62711ef071dc65dcef8ae79c3619662aff6595efb67bb000","thread":"req-v1-model/thread/1"}', NULL);
INSERT INTO "entities" ("sid", "entity", "id", "revision", "status", "deadline", "payload", "blob_id") VALUES (2, 'call', 'req-v1-model/call/2', 4, 'completed', 4102444800000, '{"access":{"calls":1,"permissions":["model"]},"admittedRevision":2,"binding":"model","createdAt":1797607296159,"deadline":4102444800000,"endedAt":1797607296172,"id":"req-v1-model/call/2","input":"sha256:539f4dca0cf6b644c025ab7fa3e536bd85f2137caedb70fad178acd1a6b9a335","outcome":{"status":"completed","value":"sha256:e41a079a1285773b66ea9fdc3f537065e221eeec1878876a741a399b81df16ad"},"outcomeRevision":4,"parent":"req-v1-model/call/1","phase":"running","release":"released","thread":"req-v1-model/thread/1"}', NULL);
INSERT INTO "entities" ("sid", "entity", "id", "revision", "status", "deadline", "payload", "blob_id") VALUES (2, 'port', 'req-v1-model/call/1/input', 5, 'ended', NULL, '{"ended":true,"refs":[]}', NULL);
INSERT INTO "entities" ("sid", "entity", "id", "revision", "status", "deadline", "payload", "blob_id") VALUES (2, 'session', 'req-v1-model', 7, 'released', NULL, '{"access":{"deadline":4102444800000,"permissions":["model","v1-model-agent"]},"format":"session-checkpoint-v1","limits":{"calls":16,"cleanupMs":500,"compaction":{"compactFraction":0.85,"enabled":true,"maxTokens":null,"pruneFraction":0.65,"resultBytes":1048576,"tailFraction":0.25},"io":{"bytes":16384,"messages":8},"receipts":16,"valueBytes":32768},"linkage":"sha256:91f0d80963b3ae51d81e67f336ec912045461bea847953bfe2b0f4c01ad24b68","title":"hello-v1","usage":{"cachedTokens":10,"inputTokens":60,"lastInputTokens":60,"outputTokens":25}}', NULL);
INSERT INTO "entities" ("sid", "entity", "id", "revision", "status", "deadline", "payload", "blob_id") VALUES (2, 'thread', 'req-v1-model/thread/1', 1, NULL, NULL, '{"call":"req-v1-model/call/1","parent":null}', NULL);
INSERT INTO "entities" ("sid", "entity", "id", "revision", "status", "deadline", "payload", "blob_id") VALUES (3, 'call', 'req-v1-state/call/1', 5, 'waiting-for-input', 4102444800000, '{"admittedRevision":1,"binding":"v1-state-agent","createdAt":1797607296198,"deadline":4102444800000,"id":"req-v1-state/call/1","input":"sha256:74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b","parent":null,"phase":"waiting","release":"pending","suspension":{"continuation":"sha256:cee343505137ba7f862f2daeacf449cfeca2b159397e3ea1398765fe724377ad","wait":{"message":null,"operation":"io.read"}},"thread":"req-v1-state/thread/1"}', NULL);
INSERT INTO "entities" ("sid", "entity", "id", "revision", "status", "deadline", "payload", "blob_id") VALUES (3, 'call', 'req-v1-state/call/2', 4, 'completed', 4102444800000, '{"admittedRevision":3,"binding":"state_write","createdAt":1797607296208,"deadline":4102444800000,"endedAt":1797607296212,"id":"req-v1-state/call/2","input":"sha256:be1447ae295493f8cd077d571cc6f103b276616bf36da6004cdf266b787b2688","outcome":{"status":"completed","value":"sha256:2430f1a2ad2982d0067885488a4c89e21ad1d7c83b115ba8f1b20acc88dfaea8"},"outcomeRevision":4,"parent":"req-v1-state/call/1","phase":"ready","release":"released","thread":"req-v1-state/thread/1"}', NULL);
INSERT INTO "entities" ("sid", "entity", "id", "revision", "status", "deadline", "payload", "blob_id") VALUES (3, 'session', 'req-v1-state', 6, 'suspended', 4102444800000, '{"access":{"deadline":4102444800000,"permissions":["state_read","state_write","v1-state-agent"]},"format":"session-checkpoint-v1","limits":{"calls":16,"cleanupMs":500,"compaction":{"compactFraction":0.85,"enabled":true,"maxTokens":null,"pruneFraction":0.65,"resultBytes":1048576,"tailFraction":0.25},"io":{"bytes":16384,"messages":8},"receipts":16,"valueBytes":32768},"linkage":"sha256:bfb2c640d178b748475d24a495bea20469fa9fdd1779fc54bd1576ce67d953ec"}', NULL);
INSERT INTO "entities" ("sid", "entity", "id", "revision", "status", "deadline", "payload", "blob_id") VALUES (3, 'thread', 'req-v1-state/thread/1', 1, NULL, NULL, '{"call":"req-v1-state/call/1","parent":null}', NULL);
INSERT INTO "events" ("sid", "ev_id", "revision", "call_id", "thread_id", "parent_id", "kind", "primary_io", "published", "payload", "blob_id") VALUES (2, 1, 1, 'req-v1-model/call/1', 'req-v1-model/thread/1', NULL, 'call.input', 0, 0, '{"binding":"v1-model-agent","input":"hello-v1","startedAt":1797607296133}', NULL);
INSERT INTO "events" ("sid", "ev_id", "revision", "call_id", "thread_id", "parent_id", "kind", "primary_io", "published", "payload", "blob_id") VALUES (2, 2, 2, 'req-v1-model/call/2', 'req-v1-model/thread/1', 'req-v1-model/call/1', 'model.request', 0, 0, '{"inputRef":"sha256:539f4dca0cf6b644c025ab7fa3e536bd85f2137caedb70fad178acd1a6b9a335"}', NULL);
INSERT INTO "events" ("sid", "ev_id", "revision", "call_id", "thread_id", "parent_id", "kind", "primary_io", "published", "payload", "blob_id") VALUES (2, 3, 2, 'req-v1-model/call/2', 'req-v1-model/thread/1', 'req-v1-model/call/1', 'message', 0, 0, '{"content":"hello-v1","role":"user"}', NULL);
INSERT INTO "events" ("sid", "ev_id", "revision", "call_id", "thread_id", "parent_id", "kind", "primary_io", "published", "payload", "blob_id") VALUES (2, 4, 4, 'req-v1-model/call/2', 'req-v1-model/thread/1', 'req-v1-model/call/1', 'message', 0, 0, '{"content":"v1-answer","role":"assistant"}', NULL);
INSERT INTO "events" ("sid", "ev_id", "revision", "call_id", "thread_id", "parent_id", "kind", "primary_io", "published", "payload", "blob_id") VALUES (2, 5, 6, 'req-v1-model/call/1', 'req-v1-model/thread/1', NULL, 'call.outcome', 0, 0, '{"binding":"v1-model-agent","durationMs":51,"endedAt":1797607296184,"outcome":{"status":"completed","value":"v1-answer"}}', NULL);
INSERT INTO "events" ("sid", "ev_id", "revision", "call_id", "thread_id", "parent_id", "kind", "primary_io", "published", "payload", "blob_id") VALUES (3, 1, 1, 'req-v1-state/call/1', 'req-v1-state/thread/1', NULL, 'call.input', 0, 0, '{"binding":"v1-state-agent","input":null,"startedAt":1797607296198}', NULL);
INSERT INTO "events" ("sid", "ev_id", "revision", "call_id", "thread_id", "parent_id", "kind", "primary_io", "published", "payload", "blob_id") VALUES (3, 2, 3, 'req-v1-state/call/2', 'req-v1-state/thread/1', 'req-v1-state/call/1', 'call.input', 0, 0, '{"binding":"state_write","input":{"key":"note","value":"private-v1-value","version":0},"startedAt":1797607296208}', NULL);
INSERT INTO "events" ("sid", "ev_id", "revision", "call_id", "thread_id", "parent_id", "kind", "primary_io", "published", "payload", "blob_id") VALUES (3, 3, 4, 'req-v1-state/call/2', 'req-v1-state/thread/1', 'req-v1-state/call/1', 'call.outcome', 0, 0, '{"binding":"state_write","durationMs":4,"endedAt":1797607296212,"outcome":{"status":"completed","value":{"version":1}}}', NULL);
INSERT INTO "receipts" ("sid", "request", "revision", "digest", "input_ref", "states") VALUES (1, 'sha256:659679bc27dcb380ad664eb505e07dcf525b646fbdf25d380a3080e822ef4fc4', 1, X'180586c940310707eba9a22d306080bfa48cd29dcaea3c0bbc17a23ece889cbc', NULL, '[{"namespace":"shared-config","revision":1,"keys":["mode"]}]');
INSERT INTO "receipts" ("sid", "request", "revision", "digest", "input_ref", "states") VALUES (2, 'claim/sha256:6581d7af0fee8d1dee3bdf623c8f8028a54e16e945aacad21a58398fa3221b02', 1, X'3b32e9fdb545e389fcd1848cdbae498d51f3bc7bc4143464f27bf96a29e1d055', X'fd5e732b68540cfb9cfa97d5b1c1cb0eb3d8acdeb8e2ef6314ba98cd9c71f53b', NULL);
INSERT INTO "receipts" ("sid", "request", "revision", "digest", "input_ref", "states") VALUES (3, '1/4', 4, X'274ab69cb0f70e1c04be1024f73cd7353ffe9d4c27e3164f4c77bbefeca86f1b', NULL, '[{"namespace":"req-v1-state","revision":1,"keys":["note"]}]');
INSERT INTO "receipts" ("sid", "request", "revision", "digest", "input_ref", "states") VALUES (3, 'claim/sha256:8f5105dff0036765b6e4d351d19510116fe55e870e21f01ccfbcb14e7d50212e', 1, X'8703b71a79078cfffb0b5c5acd7ce62661d106a76f44dd7831dce95b877df591', X'8a5b0c027112d95d4d18f81057e198bf13ed3d7989670aedcb9ec29b5e6906bf', NULL);
INSERT INTO "namespaces" ("runtime", "namespace", "revision") VALUES ('22222222-2222-4222-8222-222222222222', 'req-v1-state', 1);
INSERT INTO "namespaces" ("runtime", "namespace", "revision") VALUES ('22222222-2222-4222-8222-222222222222', 'shared-config', 1);
INSERT INTO "state" ("runtime", "namespace", "key", "version", "payload", "blob_id") VALUES ('22222222-2222-4222-8222-222222222222', 'req-v1-state', 'note', 1, '"private-v1-value"', NULL);
INSERT INTO "state" ("runtime", "namespace", "key", "version", "payload", "blob_id") VALUES ('22222222-2222-4222-8222-222222222222', 'shared-config', 'mode', 1, '"preserved"', NULL);
CREATE INDEX sessions_created ON sessions(runtime, scope, created_at DESC, journal DESC)
  WHERE kind='session' AND scope IS NOT NULL AND created_at IS NOT NULL;
CREATE INDEX sessions_updated ON sessions(runtime, scope, activity_time DESC, journal DESC)
  WHERE kind='session' AND scope IS NOT NULL AND created_at IS NOT NULL;
CREATE INDEX sessions_pending ON sessions(runtime, wake_at, journal)
  WHERE kind='session' AND custody IS NULL AND wake_at IS NOT NULL;
CREATE INDEX sessions_custody ON sessions(runtime, custody, journal)
  WHERE kind='session' AND custody IS NOT NULL;
CREATE INDEX blob_holders ON session_blobs(blob_id);
CREATE INDEX entity_blobs ON entities(blob_id) WHERE blob_id IS NOT NULL;
CREATE INDEX events_published ON events(sid, ev_id) WHERE published = 1;
CREATE INDEX event_blobs ON events(blob_id) WHERE blob_id IS NOT NULL;
CREATE INDEX receipts_revision ON receipts(sid, revision);
CREATE INDEX state_blobs ON state(blob_id) WHERE blob_id IS NOT NULL;
CREATE INDEX file_page_chunks ON file_pages(chunk_id);
CREATE INDEX file_root_assets ON file_roots(digest);
CREATE INDEX staged_chunk_refs ON staged_chunks(chunk_id);
PRAGMA application_id = 1112693081;
PRAGMA user_version = 1;
COMMIT;
PRAGMA foreign_keys = ON;
