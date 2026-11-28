/**
 * שליחת פנייה כללית (HtlOutreach): Case "פנייה כללית" ומייל לכל רשות, כמו HtlBulkRequestBatch בבקשת מידע.
 * בסוף: הסטטוס והספירות על HTL_Bulk_Request__c, כך שמסך ההתקדמות של הבקשה הרוחבית מציג גם אותה.
 */
public without sharing class HtlOutreachBatch implements Database.Batchable<Id>, Database.Stateful {

    final Id bulkId;
    final List<Id> accountIds;
    final List<Id> versionIds;
    Integer sent = 0;
    Integer failed = 0;
    List<String> missing = new List<String>();
    List<String> errors = new List<String>();

    public HtlOutreachBatch(Id bulkId, List<Id> accountIds, List<Id> versionIds) {
        this.bulkId = bulkId;
        this.accountIds = accountIds;
        this.versionIds = versionIds == null ? new List<Id>() : versionIds;
    }

    public Iterable<Id> start(Database.BatchableContext bc) {
        return accountIds;
    }

    public void execute(Database.BatchableContext bc, List<Id> scope) {
        HTL_Bulk_Request__c br = [SELECT Id, Subject__c, Body__c, Bcc_Self__c, Test_Address__c, Recipient_Role__c
                                  FROM HTL_Bulk_Request__c WHERE Id = :bulkId];
        Boolean htl = HtlBulkRequestController.isHtlSender();
        Id fromId = htl ? HtlBulkRequestController.orgWideId() : null;
        Map<Id, Account> accounts = new Map<Id, Account>([SELECT Id, Name FROM Account WHERE Id IN :scope]);
        Map<Id, HtlBulkRecipients.Recipient> rec = HtlContactRoles.forAccounts(accounts.keySet(), br.Recipient_Role__c);
        Boolean test = String.isNotBlank(br.Test_Address__c);

        List<Case> cases = new List<Case>();
        for (Id accId : scope) {
            Account a = accounts.get(accId);
            if (a == null) continue;
            HtlBulkRecipients.Recipient r = rec.get(accId);
            if (!test && (r == null || r.emails.isEmpty())) {
                missing.add(a.Name);
                continue;
            }
            cases.add(HtlOutreach.newCase(accId, r == null ? null : r.contactId, br, htl));
        }
        if (cases.isEmpty()) return;

        List<Case> created = new List<Case>();
        Database.SaveResult[] srs = Database.insert(cases, false);
        for (Integer i = 0; i < srs.size(); i++) {
            if (srs[i].isSuccess()) created.add(cases[i]);
            else {
                failed++;
                errors.add(accounts.get(cases[i].AccountId).Name + ': ' + srs[i].getErrors()[0].getMessage());
            }
        }

        List<Messaging.SingleEmailMessage> msgs = new List<Messaging.SingleEmailMessage>();
        for (Case c : created) {
            HtlBulkRecipients.Recipient r = rec.get(c.AccountId);
            String names = r == null ? null : String.join(r.names, ', ');
            Messaging.SingleEmailMessage m = HtlBulkRequestBatch.compose(null, br.Body__c, c.Id, accounts.get(c.AccountId).Name, names);
            m.setSubject(c.Subject);
            m.setToAddresses(test ? new List<String>{ br.Test_Address__c } : r.emails);
            if (br.Bcc_Self__c) m.setBccAddresses(new List<String>{ HtlBulkRequestBatch.bccAddress() });
            m.setWhatId(c.Id);
            m.setSaveAsActivity(true);
            m.setUseSignature(false);
            if (fromId != null) m.setOrgWideEmailAddressId(fromId);
            m.setCharset('UTF-8');
            if (!versionIds.isEmpty()) m.setEntityAttachments(versionIds);
            msgs.add(m);
        }

        // מייל יוצא מתוך Case מעביר אותו אוטומטית ל-Pending, ולכן מחזירים לסטטוס שהיה לפני השליחה
        List<Case> restore = new List<Case>();
        List<Case> toDelete = new List<Case>();
        Messaging.SendEmailResult[] results = Messaging.sendEmail(msgs, false);
        for (Integer i = 0; i < results.size(); i++) {
            Case c = created[i];
            if (results[i].isSuccess()) {
                sent++;
                restore.add(new Case(Id = c.Id, Status = HtlBulkRequestBatch.PERSONAL_SENT));
            } else {
                failed++;
                errors.add(accounts.get(c.AccountId).Name + ': ' + results[i].getErrors()[0].getMessage());
                toDelete.add(new Case(Id = c.Id));
            }
        }
        if (!restore.isEmpty()) Database.update(restore, false);
        if (!toDelete.isEmpty()) Database.delete(toDelete, false);
    }

    public void finish(Database.BatchableContext bc) {
        String status = failed == 0 ? 'נשלחה' : (sent == 0 ? 'נכשלה' : 'נשלחה חלקית');
        update new HTL_Bulk_Request__c(
            Id = bulkId,
            Status__c = status,
            Sent_Count__c = sent,
            Failed_Count__c = failed,
            Missing_Email_Count__c = missing.size(),
            Missing_Email__c = String.join(missing, '\n').left(131072),
            Errors__c = String.join(errors, '\n').left(131072)
        );
    }
}
