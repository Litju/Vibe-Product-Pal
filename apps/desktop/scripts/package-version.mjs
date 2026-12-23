import { readFile } from 'node:fs/promises';
import { NtExecutable, NtExecutableResource, Resource } from 'resedit';

/** The four numbers Windows wants. A release candidate has the numbers of its release. */
export const windowsFileVersion = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/u.exec(version);
  if (match === null) throw new Error(`"${version}" is not a version such as 1.2.0 or 1.2.0-rc.0.`);
  return `${match[1]}.${match[2]}.${match[3]}.0`;
};

/** What Windows shows under Properties, Details, read from the executable itself. */
export const readExecutableVersion = async (executable) => {
  const image = NtExecutable.from(await readFile(executable), { ignoreCert: true });
  const resources = NtExecutableResource.from(image);
  const [info] = Resource.VersionInfo.fromEntries(resources.entries);
  if (info === undefined) throw new Error(`${executable} has no version information.`);
  const [language] = info.getAllLanguagesForStringValues();
  const strings = language === undefined ? {} : info.getStringValues(language);
  const { fileVersionMS, fileVersionLS } = info.fixedInfo;
  return {
    fixedFileVersion: [
      fileVersionMS >>> 16,
      fileVersionMS & 0xffff,
      fileVersionLS >>> 16,
      fileVersionLS & 0xffff,
    ].join('.'),
    fileVersion: strings.FileVersion,
    productVersion: strings.ProductVersion,
  };
};

/** Throws when the executable says another version than the one being released. */
export const verifyPackagedVersion = async (executable, version) => {
  const found = await readExecutableVersion(executable);
  const numbers = windowsFileVersion(version);
  if (
    found.fixedFileVersion !== numbers ||
    found.fileVersion !== numbers ||
    found.productVersion !== version
  )
    throw new Error(
      `${executable} says ${JSON.stringify(found)}, but this is version ${version} (${numbers}).`,
    );
  return found;
};
