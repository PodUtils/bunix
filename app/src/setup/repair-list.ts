// SPDX-License-Identifier: 0BSD
import type { System } from "../release.ts";

// The .list files in var/lib/dpkg/info on the locked r10 Office layer.
const officeLayer = "edac1dfafd6a8f9eb3142dba39882d0fa2e62c45ff7c0576c1d7939257ab9285";
const office = `coinor-libcbc3.1:arm64 coinor-libcgl1:arm64 coinor-libclp1:arm64 coinor-libcoinmp0:arm64
coinor-libcoinutils3v5:arm64 coinor-libosi1v5:arm64 fonts-crosextra-caladea fonts-crosextra-carlito
fonts-opensymbol iso-codes libabsl20240722:arm64 libabw-0.1-1:arm64 libargon2-1:arm64 libblas3:arm64
libboost-iostreams1.83.0:arm64 libboost-locale1.83.0:arm64 libboost-thread1.83.0:arm64
libbox2d2:arm64 libcdr-0.1-1:arm64 libclucene-contribs1t64:arm64 libclucene-core1t64:arm64
libcmis-0.6-6t64 libcolamd3:arm64 libe-book-0.1-1:arm64 libeot0:arm64 libepubgen-0.1-1:arm64
libetonyek-0.1-1:arm64 libexttextcat-2.0-0:arm64 libexttextcat-data libfreehand-0.1-1
libgfortran5:arm64 libgpgme11t64:arm64 libgpgmepp6t64:arm64 libgstreamer-plugins-base1.0-0:arm64
libgstreamer1.0-0:arm64 libharfbuzz-icu0:arm64 libharfbuzz-subset0:arm64 libhunspell-1.7-0:arm64
libhyphen0:arm64 liblangtag-common liblangtag1:arm64 liblapack3:arm64 libltdl7:arm64
libmd4c-html0:arm64 libmd4c0:arm64 libmhash2:arm64 libmspub-0.1-1:arm64 libmwaw-0.3-3:arm64
libmythes-1.2-0:arm64 libnspr4:arm64 libnss3:arm64 libnumbertext-1.0-0:arm64 libnumbertext-data
libodfgen-0.1-1:arm64 liborc-0.4-0t64:arm64 libpagemaker-0.0-0:arm64 libpoppler147:arm64
libqxp-0.0-0 libraptor2-0:arm64 librasqal3t64:arm64 librdf0t64:arm64 libreoffice-base-core
libreoffice-calc libreoffice-common libreoffice-core libreoffice-draw libreoffice-gtk3
libreoffice-impress libreoffice-style-colibre libreoffice-uiconfig-calc libreoffice-uiconfig-common
libreoffice-uiconfig-draw libreoffice-uiconfig-impress libreoffice-uiconfig-writer
libreoffice-writer librevenge-0.0-0:arm64 libstaroffice-0.0-0:arm64 libsuitesparseconfig7:arm64
libuno-cppu3t64 libuno-cppuhelpergcc3-3t64 libuno-purpenvhelpergcc3-3t64 libuno-sal3t64
libuno-salhelpergcc3-3t64 libvisio-0.1-1:arm64 libwpd-0.10-10:arm64 libwpg-0.3-3:arm64
libwps-0.4-4:arm64 libxmlsec1t64-nss:arm64 libxmlsec1t64:arm64 libxslt1.1:arm64 libyajl2:arm64
libzmf-0.0-0:arm64 libzxcvbn0:arm64 libzxing3:arm64 poppler-utils uno-libs-private ure`.split(/\s+/);

export function repairPackages(system: System, ids: string[]): string[] {
	const names = ids.flatMap((id) => system.features?.[id]?.packages ?? []);
	if (ids.includes("office") && system.layers?.includes(officeLayer)) names.push(...office);
	return [...new Set(names)];
}
