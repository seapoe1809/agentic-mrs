# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""python3 docker/seed/test_seed_nostr.py: make seed-nostr never replaces a message key that may be in use (fake server)."""
import importlib.util, os, tempfile, unittest

_spec = importlib.util.spec_from_file_location("seed_nostr", os.path.join(os.path.dirname(os.path.abspath(__file__)), "seed_nostr.py"))
sn = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sn)


def key():
    sk = sn.new_secret_hex()
    return sn.bech32_encode("nsec", sk), sn.bech32_encode("npub", sn.pubkey_hex(sk))


class SeedNostr(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        sn.KEY_FILE = os.path.join(self.tmp.name, "keys.json")
        self.posts, self.users, self.providers = [], [], []
        sn.api = lambda method, path, body=None, allow_404=False: self.posts.append((path, body)) or {}
        sn.ensure_types = lambda: "email-type"
        sn.all_results = lambda path: self.users if path.startswith("/user") else self.providers
        self.addCleanup(self.tmp.cleanup)

    def person(self, n, listed=None, login=False, in_file=None):
        attrs = [{"uuid": "a" + n, "voided": False, "value": listed, "attributeType": {"uuid": sn.NOSTR_ATTR_UUID}}] if listed else []
        self.providers.append({"uuid": "prov" + n, "identifier": n, "retired": False, "attributes": attrs, "person": {
            "uuid": "pers" + n, "display": "Test " + n, "attributes": [{"voided": False, "value": "x@example.org", "attributeType": {"uuid": "email-type"}}]}})
        if login:
            self.users.append({"uuid": "user" + n, "retired": False, "person": {"uuid": "pers" + n}, "userProperties": {"locale": "en"}})
        if in_file:
            sn.save_keys({**sn.load_keys(), "prov" + n: {"identifier": n, "npub": in_file[1], "nsec": in_file[0]}})

    def test_login_is_left_alone(self):
        old, phone = key(), key()
        self.person("1", login=True)                                  # nothing listed: a key may still be stored
        self.person("2", login=True, listed=phone[1])                 # key made on the phone
        self.person("3", login=True, listed=phone[1], in_file=old)    # stale entry in the dev file
        before = sn.load_keys()
        sn.main([])
        self.assertEqual(self.posts, [])
        self.assertEqual(sn.load_keys(), before)

    def test_no_login(self):
        k, other = key(), key()
        self.person("1")
        self.person("2", listed=k[1], in_file=k)
        self.person("3", listed=other[1])                             # listed, key unknown here
        self.person("4", listed=other[1], in_file=k)
        sn.main([])
        self.assertEqual([p for p, _ in self.posts], ["/provider/prov1/attribute"])
        self.assertEqual(sn.load_keys()["prov4"]["npub"], k[1])
        self.assertNotIn("prov3", sn.load_keys())

    def test_logins_flag(self):
        phone = key()
        self.person("1", login=True)
        self.person("2", login=True, listed=phone[1])                 # even then a listed, unknown key stays
        sn.main(["--logins"])
        self.assertEqual([p for p, _ in self.posts], ["/user/user1", "/provider/prov1/attribute"])
        self.assertEqual(self.posts[0][1]["userProperties"]["locale"], "en")
        os.environ["AGENTICMRS_ENV"] = "production"
        self.addCleanup(os.environ.pop, "AGENTICMRS_ENV")
        self.assertRaises(SystemExit, sn.main, ["--logins"])


if __name__ == "__main__":
    unittest.main()
