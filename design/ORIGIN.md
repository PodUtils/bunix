<!-- SPDX-License-Identifier: 0BSD -->
# Where the binary files of the look come from

The photographs of the desktop come from GitHub, from the layers of the release. All other files were made on 24 December 2026 on one machine, the build server of the project (x86-64). Nothing comes from one of the short-lived test machines.

| Files | How, on the build server | From |
| --- | --- | --- |
| `fonts/*.woff2` | `npm pack @fontsource-variable/familjen-grotesk@5.3.1` and `@fontsource-variable/atkinson-hyperlegible-next@5.3.1`; `files/*-latin-wght-normal.woff2` with other names, the same bytes | the npm registry; its checksum of each package fits |
| `mark/icon-*.png` | `python3 design/mark/icons.py design/mark` | `mark/icon-maskable.svg` |
| `scene/photos/debian-*.webp`, not `debian-terminal-*`; `scene/photos/made.json`, `*.shapes.json` | the job `photos` of `features.yml` at GitHub, on an ARM machine: `desktop/feature/look/test/layers.sh` starts the shell, the window manager and the programs out of the finished layers and photographs them; then `design/scene/take.py`. Run RUN | the image and the layers by their SHA-256 in `made.json`; `scripts/check.sh scene` compares them with `inputs.lock.json`. For 192 dpi only: `desktop/feature/look/make.sh` with `DOUBLE=1`, whose sources have a commit or a sum |
| `scene/photos/SYSTEM-terminal-*.webp` | a site with this one system, `node design/scene/record.ts SYSTEM DIR`, `node design/scene/crop-terminal.mjs DIR design/scene/photos SYSTEM` | images by SHA-256: Debian 4cae5f08, Ubuntu 18496985, Arch 0179c714, Alpine b27edc4c; kernel 15a62ead |
| `shots/relief/` | the same job, `python3 design/scene/prepare.py design/scene/photos design/shots/relief` | the photographs above |
| `shots/shot-debian-*.webp` | the upper left 420 x 200 points of Debian's terminal, light and dark | `scene/photos/debian-terminal-*` |

What setup shows is what opens: the pictures beside setup are photographs of the layers that a user gets, with their own programs. Staged are the size of the windows, the time in the bar, and the content: a letter, a small program, a page about a garden, and the folders of a person who has used the desktop.

## Sums

SHA-256 of each file. `python design/origin.py --check` compares them.

```
18b2a1a39a2fa298b0ba5390aca68462669826c90925656f1c1f6796e0e1bbaf  fonts/atkinson.woff2
414d5dfe5f3d02a327f99ad9121bd77ae931b5b754565578fb0ce4fede2de268  fonts/familjen.woff2
0bdf058201601da8233f540fe5cc4553d8baf697ea22a412a3fe73503edd82b4  mark/icon-192.png
2473f2cf948c14b9e9d339df2e34d73ff5dc375af3a05b04c49039aef366e451  mark/icon-512.png
9eac27e75f0bae04f111a247b03cae0c36ab1eddf86b54f0009f0931e812ee7f  scene/photos/alpine-terminal-dark-1x-text0.webp
7f1b1fe3158cd7f7949897213569cf29e53f5f679521d7f24814c19de1a39b29  scene/photos/alpine-terminal-dark-1x-text1.webp
3de76a9e2a0312bbc50e7b11050c7411c2db8dd98c5758e443a0bd3c4f528359  scene/photos/alpine-terminal-dark-1x-text2.webp
120423dd263c5e938304c979b8ce859dd8e37dcf2e4b4c4db7dcbcf5e9ffc9ba  scene/photos/alpine-terminal-dark-1x-text3.webp
f0580f1e12cf99b9a0d767ff0a3527ab7c4726d1c981366b2651df8daeb37ac3  scene/photos/alpine-terminal-dark-1x-wall.webp
1ff7a994736c56465d5c79d4e0be7d2bccd3e932bf3fc2c2aeabf654e53f750b  scene/photos/alpine-terminal-dark-2x-text0.webp
022c32a340ab08378796ce09d1af3a9855c5cf200102dc8e1421a394518aeea8  scene/photos/alpine-terminal-dark-2x-text1.webp
79df46a0efacbc3db579102c5d0e1445642a67b8a82aefc9301ebf034f87ddbe  scene/photos/alpine-terminal-dark-2x-text2.webp
0000e3ca8547d8f27dae7a3eb06da096e525d55325acb4155960a7c36c53dddd  scene/photos/alpine-terminal-dark-2x-text3.webp
09c9f7c38d64586d4a6d3632c7809280bdab386fe1f47ec5fc60b60f6e98d199  scene/photos/alpine-terminal-dark-2x-wall.webp
d3d7db9b0880a8a4c6deefa66a4781beb720e2bffd419fc915a80ce6bf7709d2  scene/photos/alpine-terminal-light-1x-text0.webp
fcc7b7692efb1b6c1e1e050d33cf5339c7c44004a952845523fee5ca2753b72e  scene/photos/alpine-terminal-light-1x-text1.webp
5529b3955c9300748f68832d84652e5b22a8661da22982bbb87febc19c516564  scene/photos/alpine-terminal-light-1x-text2.webp
4e74fd9cfae50ccf39b07c5c42dd22f8a0ec0bdd830b2f6544f35278a54f0e4e  scene/photos/alpine-terminal-light-1x-text3.webp
42d2a3d68a34974c16d5051c8d218259eae188db4ee64adf91c2cb7264d868c1  scene/photos/alpine-terminal-light-1x-wall.webp
272829be74bd4de5628d5e047279a20c94b76a9a5b9efcc74e5da32e85db1c24  scene/photos/alpine-terminal-light-2x-text0.webp
e4043595dd4c6e03cf100702f702c4de15651a0b7f5431dc03683f4cc93d8dc3  scene/photos/alpine-terminal-light-2x-text1.webp
6fe49f1794d1c0e04ecbef97018ba026ffa88020a4dfee14a47064d0c93612c7  scene/photos/alpine-terminal-light-2x-text2.webp
f25fa7fbe9c7ac77b5ebc9648ac7d0a0de380b4a76afb5231771ae6d346141aa  scene/photos/alpine-terminal-light-2x-text3.webp
bd01d31c257fd2668f3d5b2622582fdd092baed05f1def18489aeefdb69b82e0  scene/photos/alpine-terminal-light-2x-wall.webp
6610ecafa3c8460a0c9877f242017cd4ddff292155ac544b2d9a7058d04dd218  scene/photos/arch-terminal-dark-1x-text0.webp
44cc8a7188cc57719f1eec7d005f8accb61ae688bea55772613d396ce20b19c3  scene/photos/arch-terminal-dark-1x-text1.webp
5865b67fff8e8211e941b0abf47ef84baa595998b7303fa22f3b5d3ca8fb88cc  scene/photos/arch-terminal-dark-1x-text2.webp
77b369c9700fb89cccc8ad21564fa5e966a0b3c224cc9e7bd296803a42082024  scene/photos/arch-terminal-dark-1x-text3.webp
f0580f1e12cf99b9a0d767ff0a3527ab7c4726d1c981366b2651df8daeb37ac3  scene/photos/arch-terminal-dark-1x-wall.webp
6c9806da48852382c28d8b036199c4ce63396d269f0174acf09c165272781b00  scene/photos/arch-terminal-dark-2x-text0.webp
164c63dbebbafb45f3afb702aa18c19214fb7403501b490a04603b775a687f13  scene/photos/arch-terminal-dark-2x-text1.webp
983001e8e661f519b833328b6787a67ff27e0756dd24b40e8abfa44b328d46d9  scene/photos/arch-terminal-dark-2x-text2.webp
6e1cb426d9944b9ef1f2b7ad5b0bcf30c8ff55ea82016989c6e5e9b72e86485e  scene/photos/arch-terminal-dark-2x-text3.webp
09c9f7c38d64586d4a6d3632c7809280bdab386fe1f47ec5fc60b60f6e98d199  scene/photos/arch-terminal-dark-2x-wall.webp
a9f9f314894ecfd3cd25e8346048b37cc8c82c2b382efb271fe245fc460a95f2  scene/photos/arch-terminal-light-1x-text0.webp
9f1fa7dd50fc2cf2725dda524f558b7618c4bfa450762647339304a15a201d8f  scene/photos/arch-terminal-light-1x-text1.webp
4869bf60886e6e3f255ea0910648fa0c5c59548e27b610616fcae812923f13c6  scene/photos/arch-terminal-light-1x-text2.webp
2fcf8ea7b40f5ce2d6912668148d85d712fb7a335bc9ecedc0817803f8f2016e  scene/photos/arch-terminal-light-1x-text3.webp
42d2a3d68a34974c16d5051c8d218259eae188db4ee64adf91c2cb7264d868c1  scene/photos/arch-terminal-light-1x-wall.webp
20291842dd4f2ea01c286c706125d2a4fa9e9ade9cc5d64ffdade2928b82389e  scene/photos/arch-terminal-light-2x-text0.webp
5fb618887d4ac8eff7a951ef0ea821a984743f280c4920c4e7c79ffeb22517c0  scene/photos/arch-terminal-light-2x-text1.webp
74f852cc3ac054580cb1b7704ec71264ceabb04391c1fd943c38845e69f24166  scene/photos/arch-terminal-light-2x-text2.webp
30f046bd6c64def42d3b0e001c2e5c6e23d44c4646d7baf14c2ba971099d6c31  scene/photos/arch-terminal-light-2x-text3.webp
bd01d31c257fd2668f3d5b2622582fdd092baed05f1def18489aeefdb69b82e0  scene/photos/arch-terminal-light-2x-wall.webp
7fc9752f16e323e57d6443a4e26ceeedf547a0dcff114c393ddd4f2127047765  scene/photos/debian-dark-1x-clock.webp
158d731c9594b97255be0a9cd835b088701885daec18b18dfd337d9f657c3a98  scene/photos/debian-dark-1x-dock.webp
7f8428d6b8cc47e1b8836d344583c462ed138230e58935dc79ee77a7a95e2ab9  scene/photos/debian-dark-1x-editor.webp
72e47c16be6d1a37fed38d521635dd5ce5d885aa0211d41b568c32d9b66035ec  scene/photos/debian-dark-1x-files.webp
6e20ae65725d54b415cdc57fe17c7d597f62c3f52130a80666a6bd910352d303  scene/photos/debian-dark-1x-firefox.webp
2b2b196226155e8e9b70058addf9dd6c7fd24f402cb4ba0d54c51a4f63bbdd82  scene/photos/debian-dark-1x-icons.webp
d6ac8656b64a6cfd7a34413519032e663518bd000d5ea9aadba8552da4a9e99c  scene/photos/debian-dark-1x-terminal.webp
8b961d38b10c7be015ffe0e51b24c0925baa0c91c2131b7c7c63de6120f852d0  scene/photos/debian-dark-1x-wall.webp
326f3670fc4f4a4351ca56444c40b1f04e9b2f10e8be74a1220d107bd0cd580a  scene/photos/debian-dark-1x-writer.webp
1c416f7dca16bd86f7d7fb32e4f388f71937098c2182ded9ec022ce03ec494c1  scene/photos/debian-dark-2x-clock.webp
d3817d66ee3bf60aaedd2bd605610c0ebf6f2290b809943154c3227f5eb1db19  scene/photos/debian-dark-2x-dock.webp
d39860a2fc9881399a2b8517b7aa6b11eabc8db2f87926ed3f03814a1b8dc31b  scene/photos/debian-dark-2x-editor.webp
a19fa0f44d730ea6604544c7c693654735eb346f28d0029ab7ba983fa158d5bc  scene/photos/debian-dark-2x-files.webp
9d0d5df6ade3e6d45b3b056e7079cb7c7fd45e811c3f8c0892a908f4b215ccc2  scene/photos/debian-dark-2x-firefox.webp
cf5c43de3d999531027791698d5752f17bd5e672a7b0ef3e981e6dbb4eba144f  scene/photos/debian-dark-2x-icons.webp
823c21cdfcc370e979ed1818c3e86a2cd1ff4d12884c4c5c525b79a1c85df97b  scene/photos/debian-dark-2x-terminal.webp
c03cfb526bc9385218843fcc9e6fafcbff310200c0f5d61831394169040ecb37  scene/photos/debian-dark-2x-wall.webp
a7b0bc54568a09c81ada1cdc589a797100f2a9a5cffb4117ee81a0912d2bddf4  scene/photos/debian-dark-2x-writer.webp
32a71c5811d8142522a4281ec7fad334f548903a6b1728b36963bfb1094747c6  scene/photos/debian-light-1x-clock.webp
62093edcb66150e044fc5a252fbc06db016ebb643700b3645ab235f17dcb7b0b  scene/photos/debian-light-1x-dock.webp
bd971d54976851f3bc5b65a283b699ecc25a4a70561a9c0464fe971706347050  scene/photos/debian-light-1x-editor.webp
a685807e5bef491dc29257e604dd3b92684021dded89cfa1ed11c90dab76d495  scene/photos/debian-light-1x-files.webp
7ec9fc22185930ba4f8e1a112ff33d2a880dbde2ca15b23c617f24b55247ebd1  scene/photos/debian-light-1x-firefox.webp
735fdfe670303f97e4a353cbd4419a6d42c38782cbd17612318f9a744c7697d4  scene/photos/debian-light-1x-icons.webp
f6dfcbc2b9f46bd46f345e6bc1c027a5652ad05086e5508102bca35b75862e0f  scene/photos/debian-light-1x-terminal.webp
785d1a09c4699a7f41d7f2e4c1f18a1920b6b8f698a23433974e078c774de12e  scene/photos/debian-light-1x-wall.webp
7a673a372afd7c251bdea3e60fce003a6bd7bfbe6eeafa539e69cc3676db3b86  scene/photos/debian-light-1x-writer.webp
d30eb8614d4109fdb979a612757d4eb63987ad99ced5700d36623b23c265e7de  scene/photos/debian-light-2x-clock.webp
dc8df1e4d7ae62a5a629d36a6412b5f2752dfa4d4329537039ae29b9be76c47b  scene/photos/debian-light-2x-dock.webp
145f999287cfb49b2c8cbc510c74bcd66599c0554f837bec53469fa2b59796fd  scene/photos/debian-light-2x-editor.webp
3a40b72e775b7241fea1d4d2156a7b413fdf3885ac39cad5fa4c5deea8269288  scene/photos/debian-light-2x-files.webp
802554a062f72cd3c5d34165383daeebeb8ff3530a5562294a3fc0cf880bd6cd  scene/photos/debian-light-2x-firefox.webp
2a359afa59a0ea57af4ae61fada56202105b08c136a36d6e17ffb49ded7b72ef  scene/photos/debian-light-2x-icons.webp
edbd3dc536fb5a87aaea49f14f378e66ef023ab03b0123b2c73bb15a479b6dda  scene/photos/debian-light-2x-terminal.webp
a2c8b07ed69e17a2d00b8e4e00fa0a7bcdea37e46845c0a6eca20b5a512853b0  scene/photos/debian-light-2x-wall.webp
292abbde4781e0d1d7b70e638f683091c2e96eac3f3d0a016798c1ebda744f7c  scene/photos/debian-light-2x-writer.webp
81d595456db68653c8358440c9291d6ed40055e9efb2d73a38b5c1cbd8c76d67  scene/photos/debian-terminal-dark-1x-text0.webp
1a0f1ad517173c84d54a28a52af86aeb165d45096ba896c9a61bf9c88971d323  scene/photos/debian-terminal-dark-1x-text1.webp
acfdb26ac4835db1eba1626d6ea88e136de8e216a5b87cd0449fe3ec1f2d61c2  scene/photos/debian-terminal-dark-1x-text2.webp
78c5c097a42f9c7b55bd6e905710ab803c6f8f727117e803b11492fed40d007c  scene/photos/debian-terminal-dark-1x-text3.webp
f0580f1e12cf99b9a0d767ff0a3527ab7c4726d1c981366b2651df8daeb37ac3  scene/photos/debian-terminal-dark-1x-wall.webp
7989c0357fc05365ca90f41077c08f76ee2543ec3f41d7aa4754e0bb03a2c9b9  scene/photos/debian-terminal-dark-2x-text0.webp
ba79a21d9e23fca0df01b98d4d37631cae66080b6ced14e0748f0238eb1e9fd6  scene/photos/debian-terminal-dark-2x-text1.webp
57e5da5bba6c2adfae02345d8ff44b6a1d21df95a8017a8aee06660f18580ac3  scene/photos/debian-terminal-dark-2x-text2.webp
ecdb5c27432e7326e34a9eb70d208b2d6c65f805d5c8e1ea198cb6a87090ad84  scene/photos/debian-terminal-dark-2x-text3.webp
09c9f7c38d64586d4a6d3632c7809280bdab386fe1f47ec5fc60b60f6e98d199  scene/photos/debian-terminal-dark-2x-wall.webp
0dd3673a5b229a9a5e0a03cacd1f48e405d2e1cf54b0f0a463e20149bcc10e1a  scene/photos/debian-terminal-light-1x-text0.webp
eec3432dacd73ad6e4f0f2f79a7ca5c303f8a7fa36937d0b6cf1a363fa0a8e4d  scene/photos/debian-terminal-light-1x-text1.webp
814bacedb0c74a68a7350a2d2585e82b9d8ba963c4339ff1c9a08367dc76a4eb  scene/photos/debian-terminal-light-1x-text2.webp
42a17fc675aed80d86572b99085babe74998003ffc90baa93bc452367862c064  scene/photos/debian-terminal-light-1x-text3.webp
42d2a3d68a34974c16d5051c8d218259eae188db4ee64adf91c2cb7264d868c1  scene/photos/debian-terminal-light-1x-wall.webp
6397c74cc48b36fc4e1dc92558cfa0f50ec7063b4e532e21583fa92bacf6c916  scene/photos/debian-terminal-light-2x-text0.webp
c39d01c73a44e7d5c2f2aff005f789df1afbc1ab569225c41adc37cfc511dc95  scene/photos/debian-terminal-light-2x-text1.webp
574851a4ced170da040ae7865987ce66f08dfb28e650ba6d7d75afbc78637639  scene/photos/debian-terminal-light-2x-text2.webp
e5cd3f4354bdee6cca90c407dcf6878e920db77e7bf74397e42d3308d994355b  scene/photos/debian-terminal-light-2x-text3.webp
bd01d31c257fd2668f3d5b2622582fdd092baed05f1def18489aeefdb69b82e0  scene/photos/debian-terminal-light-2x-wall.webp
6dfdeba9138296a51ca509e0fe1d792a0d67a6e62b070d73e3a213e95c7f90e9  scene/photos/ubuntu-terminal-dark-1x-text0.webp
2351a2b13fbfb94f2222bad9c42becc0962becff5718c40f368ab657731c0031  scene/photos/ubuntu-terminal-dark-1x-text1.webp
acfdb26ac4835db1eba1626d6ea88e136de8e216a5b87cd0449fe3ec1f2d61c2  scene/photos/ubuntu-terminal-dark-1x-text2.webp
78c5c097a42f9c7b55bd6e905710ab803c6f8f727117e803b11492fed40d007c  scene/photos/ubuntu-terminal-dark-1x-text3.webp
f0580f1e12cf99b9a0d767ff0a3527ab7c4726d1c981366b2651df8daeb37ac3  scene/photos/ubuntu-terminal-dark-1x-wall.webp
336cc0e02bca8e715e30b2aebf4b2cd5db28683af3bc2311ad1630db0b317df6  scene/photos/ubuntu-terminal-dark-2x-text0.webp
d3535c412b1887522f46e5c0a7d1280ef6b97b87ea733fb1ef280597ad84488b  scene/photos/ubuntu-terminal-dark-2x-text1.webp
57e5da5bba6c2adfae02345d8ff44b6a1d21df95a8017a8aee06660f18580ac3  scene/photos/ubuntu-terminal-dark-2x-text2.webp
ecdb5c27432e7326e34a9eb70d208b2d6c65f805d5c8e1ea198cb6a87090ad84  scene/photos/ubuntu-terminal-dark-2x-text3.webp
09c9f7c38d64586d4a6d3632c7809280bdab386fe1f47ec5fc60b60f6e98d199  scene/photos/ubuntu-terminal-dark-2x-wall.webp
bc36c7acf4332f568fdf4cf290f2e3df5393a68fa3e5803ec06080b7aa7cb16c  scene/photos/ubuntu-terminal-light-1x-text0.webp
54fcb32e231f92ccf2fc38bc144a366cac205561fb44a8b9650bd5f48191c4e4  scene/photos/ubuntu-terminal-light-1x-text1.webp
814bacedb0c74a68a7350a2d2585e82b9d8ba963c4339ff1c9a08367dc76a4eb  scene/photos/ubuntu-terminal-light-1x-text2.webp
42a17fc675aed80d86572b99085babe74998003ffc90baa93bc452367862c064  scene/photos/ubuntu-terminal-light-1x-text3.webp
42d2a3d68a34974c16d5051c8d218259eae188db4ee64adf91c2cb7264d868c1  scene/photos/ubuntu-terminal-light-1x-wall.webp
582232b897ece1f718c8771ddfe54985c1d1b7fa90752db630576d4a0996a9b8  scene/photos/ubuntu-terminal-light-2x-text0.webp
71b9208773ddd7da35ff9569a71430da1355de50fd5ef4c72406c79bd21be2df  scene/photos/ubuntu-terminal-light-2x-text1.webp
574851a4ced170da040ae7865987ce66f08dfb28e650ba6d7d75afbc78637639  scene/photos/ubuntu-terminal-light-2x-text2.webp
e5cd3f4354bdee6cca90c407dcf6878e920db77e7bf74397e42d3308d994355b  scene/photos/ubuntu-terminal-light-2x-text3.webp
bd01d31c257fd2668f3d5b2622582fdd092baed05f1def18489aeefdb69b82e0  scene/photos/ubuntu-terminal-light-2x-wall.webp
350197107db5a0acea1fb33c4e2a47a52fbf246f1df1fb1eef08ddc11ce8388b  shots/shot-debian-dark.webp
16d5d3377106c0b0bbc89a45eefce11568b8b088f3543c7e662ecb9a0504389f  shots/shot-debian-light.webp
1729229aa21a84603433d854e39282bc65820b7c0c1519f75a7bd084661c3e91  shots/relief/alpine-terminal/dark/core.1.webp
e430707ddad286844f18bbac5b2a2a2c93f256bb4e60854340a8b109e5dddc58  shots/relief/alpine-terminal/dark/core.2.webp
c67f233329676368f6a5630386c5e018fd4215ad7b5f4f054d817fa77d67f65c  shots/relief/alpine-terminal/dark/core.r.webp
16dc99f2f6013ccead1f6c56807693a88108c5e87b0fcf0a727d307f35db2655  shots/relief/alpine-terminal/dark/core.r2.webp
a83939764b05f149e8e348043c7ea89fafbbe3b5dd25b92470568b4fc75940ab  shots/relief/alpine-terminal/light/core.1.webp
abd8982d38a6a3c2daa2d465deb4d86657485a714c9426cd6572a12ef380c7e4  shots/relief/alpine-terminal/light/core.2.webp
aeea328292015ff17600e8d91781ddba75ca4acb7c31bc2f6a3d8ecf54660632  shots/relief/alpine-terminal/light/core.r.webp
d6a23e34d590e20298860c4124c9dd970d72d3b3d65f834999127c8de51750e3  shots/relief/alpine-terminal/light/core.r2.webp
e9c0eafd1c3f271285e5688ca7d8b1697f452cd3ac6966ea42a410d5fccecc50  shots/relief/arch-terminal/dark/core.1.webp
109b2e31fb245795f71f6b0273e5976dfc4b8d2ff0fc3af84ed9fb42bd06b307  shots/relief/arch-terminal/dark/core.2.webp
b72015d3c7462b30ed77f67c2e7e9765cfb98512d8ea14bd8fcc7b7dcb8d7f51  shots/relief/arch-terminal/dark/core.r.webp
f351a43febccd4952ca487be69be64ced1f02755e1d436de67d96acf0a2b6720  shots/relief/arch-terminal/dark/core.r2.webp
47c631b579230a577b8bbd06e3b42095245ddb896a50f8685521c42505d68719  shots/relief/arch-terminal/light/core.1.webp
1cddee173038a40fdd7066f015fcff6d652bd0f619c67c914c5db1bf78aa9ee5  shots/relief/arch-terminal/light/core.2.webp
3f1ac62de4e0fef8b58a3cd2fd7928560cf54adbe3e49e79f7b573e3c09b4796  shots/relief/arch-terminal/light/core.r.webp
589acccddcee78e6655181017317890ae5b9435b2ff852e0cccf1eb9b27f5ebc  shots/relief/arch-terminal/light/core.r2.webp
f261895b7f01a49c96b5b7f0ada4471f5569467b397371255148e3c3bcfa7116  shots/relief/debian-desktop/dark/core.1.webp
6e2495d35781b020e0e57417513f5fa5d4f942db8419ee779b6e1b325a180ddf  shots/relief/debian-desktop/dark/core.2.webp
f5c4058d42c73e5c9cb6e5b413613a502b7ddc6b22592f0a814e71b64ccf7136  shots/relief/debian-desktop/dark/core.r.webp
3f54de49577f6549e095df22f8ba3f75feac5307bc497323b20d3095d17a617a  shots/relief/debian-desktop/dark/core.r2.webp
180073ed3b43095202fa733f27f8a694ad7b2c4dd4e63ad0abdee969d222f8c2  shots/relief/debian-desktop/dark/editor.1.webp
0b0c8d06ef782869ecff7ae4b2b5dc54de5cd0bd131b4e666e9e1b9966296755  shots/relief/debian-desktop/dark/editor.2.webp
b8bdf7523cbaac2fb32bc662bcfd1e65f2b728fc83ace939d98fad4758a2c026  shots/relief/debian-desktop/dark/editor.r.webp
0f244167fc84143b98f967bc04babc3e51936f1b968e9fe966f09fdc2f774787  shots/relief/debian-desktop/dark/editor.r2.webp
534e9e285725ce426d1be4dc40483ea8d36b918ebcce38f79e25bb3ef0469f48  shots/relief/debian-desktop/dark/firefox.1.webp
37427eaeac7e28d5c8ef9b73a2204bff5c3bd3d7bbd79ddbfd1a0d67f87d5f5b  shots/relief/debian-desktop/dark/firefox.2.webp
f89f99b790b07b36204a0635ab6dc52ee3429edbb53233bf820aa7a5d1090bc3  shots/relief/debian-desktop/dark/firefox.r.webp
4e774b936974c797db94f78286d32ee54a1e66b0544d08bfac7a338a500f334a  shots/relief/debian-desktop/dark/firefox.r2.webp
a1024d9e6d7f01bcd7301bbf8ddbf17175fd4cb81cd373a8c04b344a6e092be6  shots/relief/debian-desktop/dark/wall.1.webp
49c81b3418ec6aab74b02d470da8c5a9b24fbb7b983b665f3eff7ebf504883f3  shots/relief/debian-desktop/dark/wall.2.webp
8b71bdfd87b29aad3f20e1c91eb4a155fcd7ef7b2b631fb93f7106dd8eedae70  shots/relief/debian-desktop/dark/wall.r.webp
a041a084d4179fc59990be67ef9067113b89b1185fd79ed111a7f9e19ea32888  shots/relief/debian-desktop/dark/wall.r2.webp
931d8efa0896aa537e509034f8bce175348c1215683d3003fb2a7270b71e7aa0  shots/relief/debian-desktop/dark/writer.1.webp
470c64b203158d526dbae6ee529d6c0e15aa7fe67dabc759dc5c08f941a9f35a  shots/relief/debian-desktop/dark/writer.2.webp
bbcd2ff99627f934e0bdbb2fc007f0c62a715854a031916960df77f6399b8ebd  shots/relief/debian-desktop/dark/writer.r.webp
2424a7eebc56ec8a8baba7abdd2961b70c107b8f0f47a348e4bf362d86c445e8  shots/relief/debian-desktop/dark/writer.r2.webp
61ad03a5d444dccdc981d9f0a28527f4989c0cf5e60d0cafffbcb5a8f8317104  shots/relief/debian-desktop/light/core.1.webp
dbf9d92124fee1990c9ac69d8dea06954d4f12f8680cb868366be598216bdf4b  shots/relief/debian-desktop/light/core.2.webp
d1c8ad615eb067a2114b0c931b1006b9b4bb00edb44a566619dee13e22278bd5  shots/relief/debian-desktop/light/core.r.webp
9c390120bbd64c58eec21fd2ee98dbf70e7b3247a9abd2350603fed21bb5a76b  shots/relief/debian-desktop/light/core.r2.webp
28a681403b80b1811cdf647714c28a6cdd33f4ec57e86b565ff191a4708460a4  shots/relief/debian-desktop/light/editor.1.webp
7d5d4f5e03a8060e0e5d48e377084914556bfebbde990285c5d4536060b5692a  shots/relief/debian-desktop/light/editor.2.webp
ac1258a332929f6a93e69fbe168c6f4ffe4bba76b935bf3f6ee353fea0740b00  shots/relief/debian-desktop/light/editor.r.webp
ccc8b46fcf42b57411acd0c3dd7506edfce5ceaac741b2335550bd4999085380  shots/relief/debian-desktop/light/editor.r2.webp
d38fd678043981bad08eb419e72c675269c6714b105ac4df6a474b468c9447a2  shots/relief/debian-desktop/light/firefox.1.webp
83ed0b0270959a6d0350c316122e85c42d8bac3119c5c9e0344b3f3a84131c5d  shots/relief/debian-desktop/light/firefox.2.webp
1c28c303116dcccbf25c0a8a0a851b5e274856aa80f6984e2081666b562b2754  shots/relief/debian-desktop/light/firefox.r.webp
f3c54f41cb65ca6520e57859196301af6150cda339606c7f62201746b613d3a8  shots/relief/debian-desktop/light/firefox.r2.webp
13398457781cfd24ca3f56bdc3df1694f65b22bbc6f5e102b5d91e603b365577  shots/relief/debian-desktop/light/wall.1.webp
41b94cd8138e8a8c3584382c04c4f4206be8a525f36c9f3f8103daf48a7e67a8  shots/relief/debian-desktop/light/wall.2.webp
c4db64a228a7b1600871fff6d3e010433f94efd24c430569bd920099be4c1bae  shots/relief/debian-desktop/light/wall.r.webp
725a7c8ad48e751134342e4fc2a6a1423eccd11c32f8658eefb07fb48d74e744  shots/relief/debian-desktop/light/wall.r2.webp
2b2dadcd4cc3bc87660a50191049022c8c3a50c1e04cbbd5a9de59a02c51ed6d  shots/relief/debian-desktop/light/writer.1.webp
c94b123dcd4f8fe3dae50288f8024dabef3c71ea592e7fa7f879486449aa6085  shots/relief/debian-desktop/light/writer.2.webp
5e9fdefad0036b5ec78d1bd72d2e7b9ac31716730c8866e429966c464458017c  shots/relief/debian-desktop/light/writer.r.webp
cb267c0f7ed738ec99e54053ac2c5e249b1e26bc5fb8211878233cffb077e9ff  shots/relief/debian-desktop/light/writer.r2.webp
875626549296e162a52c79c3a931f215008846f62fa25c4514167f074cf1a6ac  shots/relief/debian-terminal/dark/core.1.webp
dfcc4e7bd5b1c92bd9bd54c61dd2b193bed2e43888baf5a659aa0a97c75490c4  shots/relief/debian-terminal/dark/core.2.webp
744999c7b2842ac05a33cd7e2962cac70c42441ab7ee57b58921346f3866c257  shots/relief/debian-terminal/dark/core.r.webp
6c4c0ba3a3184a0ad2e69e3ea1458f46513de59b418a51b51a5cd85baa9f16ad  shots/relief/debian-terminal/dark/core.r2.webp
424d1cfd5b443b5e5bbafcc1f6248705796745bbfdb1ad25434f9eec34cea81e  shots/relief/debian-terminal/light/core.1.webp
5b1f0f9ce5e57496b61928f8be996a88e8d3e837728269bc929214e554462570  shots/relief/debian-terminal/light/core.2.webp
c7ed4de5b9c56eed34e6ec7f12bd18ae4b311ddbbc7aaefbaab512eefe8ee636  shots/relief/debian-terminal/light/core.r.webp
c195b8f57f0e59bd88c2639158147b43626089bed420c7b936b2351eea6498ff  shots/relief/debian-terminal/light/core.r2.webp
e8583ff4f16c53c9a0df817f923c4695e1b6ec1131d0ee8ced4641fc95cc923d  shots/relief/ubuntu-terminal/dark/core.1.webp
8546a4353b0bc96c32556f30757c62d0b85ec3100dbb48afce113ae4a4a1b292  shots/relief/ubuntu-terminal/dark/core.2.webp
737b56761a1967f88744b7c5e4ace57e3afba89b909e399d0662cfd6c0e1e257  shots/relief/ubuntu-terminal/dark/core.r.webp
534bb8cd0391071dac15e2b0a02de47d74e577ab5e3267ab254f713d96f65cb6  shots/relief/ubuntu-terminal/dark/core.r2.webp
73088af742d8d4767080df3a7b53e1a093c5ec01608613c296047f240837ed44  shots/relief/ubuntu-terminal/light/core.1.webp
ff79d1deb5cf66b35fc085dbbb8cc746f0654936ac658fc96c91c0f240f49bae  shots/relief/ubuntu-terminal/light/core.2.webp
2c24b403ce48be932f6b9bb867acd0586fe7e48eae1358199e252172bee38f10  shots/relief/ubuntu-terminal/light/core.r.webp
12cd2e57f00b5e5d04a4ff6076fe2961af691c039fc25b6e0da88e30c9ff42b0  shots/relief/ubuntu-terminal/light/core.r2.webp
8f090809c57b916e545a587f3364eb7a7fca74f205f93a1123b5eccee5693f1f  shots/relief/inline.css
```
