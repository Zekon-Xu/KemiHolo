/*
 * This file is auto-generated.  DO NOT MODIFY.
 * Using: C:\\Users\\Administrator\\AppData\\Local\\Android\\Sdk\\build-tools\\36.1.0\\aidl.exe -pC:\\Users\\Administrator\\AppData\\Local\\Android\\Sdk\\platforms\\android-36\\framework.aidl -IC:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\in -oC:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\out C:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\in\\com\\xiaomi\\xms\\wearable\\message\\IMessageListener.aidl
 *
 * DO NOT CHECK THIS FILE INTO A CODE TREE (e.g. git, etc..).
 * ALWAYS GENERATE THIS FILE FROM UPDATED AIDL COMPILER
 * AS A BUILD INTERMEDIATE ONLY. THIS IS NOT SOURCE CODE.
 */
package com.xiaomi.xms.wearable.message;
// Declare any non-default types here with import statements
public interface IMessageListener extends android.os.IInterface
{
  /** Default implementation for IMessageListener. */
  public static class Default implements com.xiaomi.xms.wearable.message.IMessageListener
  {
    @Override public void onMessageReceived(java.lang.String id, byte[] data) throws android.os.RemoteException
    {
    }
    @Override
    public android.os.IBinder asBinder() {
      return null;
    }
  }
  /** Local-side IPC implementation stub class. */
  public static abstract class Stub extends android.os.Binder implements com.xiaomi.xms.wearable.message.IMessageListener
  {
    /** Construct the stub and attach it to the interface. */
    @SuppressWarnings("this-escape")
    public Stub()
    {
      this.attachInterface(this, DESCRIPTOR);
    }
    /**
     * Cast an IBinder object into an com.xiaomi.xms.wearable.message.IMessageListener interface,
     * generating a proxy if needed.
     */
    public static com.xiaomi.xms.wearable.message.IMessageListener asInterface(android.os.IBinder obj)
    {
      if ((obj==null)) {
        return null;
      }
      android.os.IInterface iin = obj.queryLocalInterface(DESCRIPTOR);
      if (((iin!=null)&&(iin instanceof com.xiaomi.xms.wearable.message.IMessageListener))) {
        return ((com.xiaomi.xms.wearable.message.IMessageListener)iin);
      }
      return new com.xiaomi.xms.wearable.message.IMessageListener.Stub.Proxy(obj);
    }
    @Override public android.os.IBinder asBinder()
    {
      return this;
    }
    @Override public boolean onTransact(int code, android.os.Parcel data, android.os.Parcel reply, int flags) throws android.os.RemoteException
    {
      java.lang.String descriptor = DESCRIPTOR;
      if (code >= android.os.IBinder.FIRST_CALL_TRANSACTION && code <= android.os.IBinder.LAST_CALL_TRANSACTION) {
        data.enforceInterface(descriptor);
      }
      if (code == INTERFACE_TRANSACTION) {
        reply.writeString(descriptor);
        return true;
      }
      switch (code)
      {
        case TRANSACTION_onMessageReceived:
        {
          java.lang.String _arg0;
          _arg0 = data.readString();
          byte[] _arg1;
          _arg1 = data.createByteArray();
          this.onMessageReceived(_arg0, _arg1);
          reply.writeNoException();
          break;
        }
        default:
        {
          return super.onTransact(code, data, reply, flags);
        }
      }
      return true;
    }
    private static class Proxy implements com.xiaomi.xms.wearable.message.IMessageListener
    {
      private android.os.IBinder mRemote;
      Proxy(android.os.IBinder remote)
      {
        mRemote = remote;
      }
      @Override public android.os.IBinder asBinder()
      {
        return mRemote;
      }
      public java.lang.String getInterfaceDescriptor()
      {
        return DESCRIPTOR;
      }
      @Override public void onMessageReceived(java.lang.String id, byte[] data) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _data.writeString(id);
          _data.writeByteArray(data);
          boolean _status = mRemote.transact(Stub.TRANSACTION_onMessageReceived, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
    }
    static final int TRANSACTION_onMessageReceived = (android.os.IBinder.FIRST_CALL_TRANSACTION + 0);
  }
  /** @hide */
  public static final java.lang.String DESCRIPTOR = "com.xiaomi.xms.wearable.message.IMessageListener";
  public void onMessageReceived(java.lang.String id, byte[] data) throws android.os.RemoteException;
}
