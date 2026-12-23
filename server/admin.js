"use strict";
// Tarefas de quem cuida do servidor (podem rodar com ele ligado):
//   node server/admin.js listar
//   node server/admin.js criar pessoa@exemplo.com "Nome da Pessoa"
//   node server/admin.js nova-senha pessoa@exemplo.com
//   node server/admin.js copia arquivo.db
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { readName, readEmail } = require("./account-fields.js");
const { loadConfig } = require("./config.js");
const { hashPassword } = require("./password.js");
const { openStore } = require("./store.js");

const usage = `Comandos:
  listar                     mostra as contas
  criar <e-mail> "<nome>"    cria uma conta com uma senha provisória
  nova-senha <e-mail>        troca a senha por uma provisória e encerra as sessões
  copia <arquivo>            grava uma cópia de segurança do banco de dados`;
const same_dir_hint = "Se o servidor usa TASKS_DATA_DIR, use a mesma aqui.";

function createPassword() {
    return crypto.randomBytes(9).toString("base64url");
}

function listAccounts(store) {
    const accounts = store.listAccounts();
    accounts.forEach(({ name, email, created_at }) => {
        console.log(`${email}  ${name}  (desde ${new Date(created_at).toLocaleDateString("pt-BR")})`);
    });
    console.log(`Contas: ${accounts.length}`);
}

async function createAccount(store, email, name) {
    const fields = { email: readEmail(email), name: readName(name) };
    const password = createPassword();
    if (!store.createAccount({ ...fields, password_hash: await hashPassword(password) })) {
        throw new Error("Já existe uma conta com este e-mail.");
    }
    console.log(`Conta criada. Senha provisória: ${password}\nPeça para a pessoa trocar a senha em Configurações.`);
}

async function resetPassword(store, email) {
    const account = store.findAccountByEmail(readEmail(email));
    if (!account) {
        throw new Error("Nenhuma conta usa este e-mail.");
    }
    const password = createPassword();
    store.updatePassword(account.id, await hashPassword(password));
    console.log(`Nova senha provisória: ${password}\nPeça para a pessoa trocar a senha em Configurações.`);
}

function copyDatabase(store, file) {
    const full_path = path.resolve(file);
    // No Windows, o que vem depois dos dois-pontos vai para uma parte escondida
    // do arquivo, que aparece vazio.
    if (process.platform === "win32" && path.basename(full_path).includes(":")) {
        throw new Error('O nome da cópia não pode ter ":". Se quiser pôr a hora, escreva 14h30.');
    }
    try {
        // Reserva o nome: daqui em diante o arquivo é deste comando.
        fs.closeSync(fs.openSync(full_path, "wx"));
    } catch (error) {
        const reasons = {
            EEXIST: `Já existe um arquivo com este nome: ${full_path}\nEscolha outro, por exemplo com a data.`,
            ENOENT: `A pasta ${path.dirname(full_path)} não existe.`
        };
        throw new Error(reasons[error.code] || `Não foi possível criar ${full_path}: ${error.message}`);
    }
    try {
        store.copyTo(full_path);
    } catch (error) {
        // Sem espaço no disco, por exemplo: um pedaço pareceria uma cópia boa.
        [full_path, `${full_path}-journal`].forEach((name) => fs.rmSync(name, { force: true }));
        throw new Error(`A cópia não foi feita: ${error.message}`);
    }
    console.log(`Cópia gravada em ${full_path}`);
}

// Quantas informações cada comando pede e o que ele faz.
const commands = new Map([
    ["listar", { arg_count: 0, run: listAccounts }],
    ["criar", { arg_count: 2, run: createAccount }],
    ["nova-senha", { arg_count: 1, run: resetPassword }],
    ["copia", { arg_count: 1, run: copyDatabase }]
]);

async function main([name, ...words]) {
    const command = commands.get(name);
    if (!command) {
        throw new Error(usage);
    }
    // A última informação pode ter espaços e vir sem aspas (nome ou caminho).
    const last_index = Math.max(0, command.arg_count - 1);
    const args = [...words.slice(0, last_index), words.slice(last_index).join(" ")];
    if (args.filter(Boolean).length < command.arg_count) {
        throw new Error(usage);
    }
    const { databaseFile } = loadConfig();
    const is_new = !fs.existsSync(databaseFile);
    if (is_new && name !== "criar") {
        throw new Error(`Não há banco de dados em ${databaseFile}. ${same_dir_hint}`);
    }
    const store = openStore(databaseFile);
    try {
        await command.run(store, ...args);
    } finally {
        store.close();
        console.log(is_new
            ? `Atenção: não havia banco de dados, e um novo foi criado em ${databaseFile}. ${same_dir_hint}`
            : `Dados: ${databaseFile}`);
    }
}

main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
