trigger HtlContactRoleTrigger on Contact (before insert, before update) {
    HtlContactRoles.markNonCommissioners(Trigger.new);
}
