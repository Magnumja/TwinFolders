import type { FolderHealth } from "../types";
import { FILE_MANAGER } from "./platform";

/** Why something failed and what to do, in the person's words. */
export interface Problem {
  title: string;
  fix: string;
}

type Rule = [RegExp, Problem];

/** Shared by whole folders and single files. */
const COMMON: Rule[] = [
  [/no space left|insufficient space|not enough space|disk quota/i, { title: "O disco está cheio", fix: "Libere espaço neste computador." }],
  [/permission denied|access is denied|operation not permitted|read-only file system/i, { title: "Sem permissão para gravar", fix: "Dê à sua conta permissão de leitura e escrita nesse local." }],
];

const FOLDER: Rule[] = [
  [/folder marker missing/i, { title: "A pasta não está completa", fix: "Falta a marca (.stfolder) que confirma que esta é a pasta certa. Se ela fica num disco externo ou de rede, conecte-o. Se foi movida, devolva-a ao lugar. A troca parou para não tratar os arquivos como apagados." }],
  [/folder path missing|no such file or directory|cannot find the (path|file)/i, { title: "A pasta não foi encontrada", fix: "Ela foi movida, renomeada ou está num disco desconectado. Devolva-a ao lugar ou conecte o disco." }],
  ...COMMON,
];

const FILE: Rule[] = [
  [/contains ignored files/i, { title: "Apagada no outro computador, mas ainda tem arquivos ignorados aqui", fix: "Guarde o que quiser desses arquivos e apague a pasta aqui." }],
  [/directory has been deleted on a remote device|directory is not empty/i, { title: "Apagada no outro computador, mas ainda tem arquivos aqui", fix: "Guarde o que quiser desses arquivos e apague a pasta aqui." }],
  [/being used by another process|sharing violation|resource busy/i, { title: "Aberto em outro programa", fix: "Feche o arquivo no programa que está usando." }],
  [/no connected device has the required version|peers who had this file went away|connection closed/i, { title: "O computador que tem a versão nova está desligado", fix: "Ligue esse computador; o arquivo vem em seguida." }],
  [/modified but not rescanned|file has changed while syncing/i, { title: "Mudou durante a troca", fix: "Não precisa fazer nada: ele será conferido de novo." }],
  [/filename.*(invalid|reserved|not allowed)|invalid filename|(name|path) (is )?too long|ends with (space|period)/i, { title: "O nome não funciona neste computador", fix: "Renomeie o arquivo no computador onde foi criado: nome mais curto e sem : ? * \" < > |" }],
  ...COMMON,
];

const match = (rules: Rule[], message: string) => rules.find(([re]) => re.test(message))?.[1];

/** A folder that stopped as a whole. Unknown reasons keep Syncthing's own words on screen. */
export function folderProblem(message: string): Problem {
  return match(FOLDER, message) ?? { title: "A pasta parou de sincronizar", fix: `Abra a pasta no ${FILE_MANAGER} e veja se ela está no lugar. A mensagem original está abaixo.` };
}

/** One file that failed; null when the reason is not one we can explain. */
export function fileProblem(message: string): Problem | null {
  return match(FILE, message) ?? null;
}

/** One line for the folder row. */
export function errorLine(h: Extract<FolderHealth, { kind: "error" }>): string {
  if (h.files > 0) return h.files === 1 ? "1 arquivo não pôde ser atualizado" : `${h.files} arquivos não puderam ser atualizados`;
  return folderProblem(h.message).title;
}
