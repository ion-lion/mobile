import {loadContacts} from './load'

export const sources = {
  contactsLoad: <Scope extends string, Visit extends string | number>([server, owner, scope, visit]: [
    string,
    string,
    Scope,
    Visit,
  ]) => loadContacts(server, owner, scope, visit),
}
